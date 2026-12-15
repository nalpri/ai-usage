import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ClaudeQuotaCollectionError, type ProviderQuotaBatchSource } from '@ai-usage/local-collectors';
import { HARNESS_ADAPTERS, type HarnessAdapter } from '@ai-usage/local-collectors/collectors';
import { claudeAccountFingerprint } from '@ai-usage/local-collectors/executor-observations';
import {
  BoundedProcessError,
  type BoundedProcessOptions,
  type BoundedProcessRunner,
} from '@ai-usage/local-machine/bounded-process';
import { setClaudeSkillObservationCeilingForTesting } from '@ai-usage/local-machine/claude-session-facts';
import { LocalHistoryError } from '@ai-usage/local-machine/errors';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { aiUsageConfigPath, repoAiUsageConfigPath } from '@ai-usage/local-machine/machine-config';
import { resolvePathCandidates } from '@ai-usage/local-machine/platform-paths';
import { seedHarnessHome } from '@ai-usage/local-machine/testing/harness-home';
import { TestMemoryStorage } from '@ai-usage/local-machine/testing/memory-storage';
import { canonicalInstantFromDate, parseCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import type { CodexWorkObservation } from '@ai-usage/report-core/codex-work-observation';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import { HARNESS_METADATA } from '@ai-usage/report-core/harness-metadata';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import type { SessionLaunchEdge, SessionLaunchEvidence } from '@ai-usage/report-core/session-lineage';
import { completeSkillObservationCollection, type SkillObservation } from '@ai-usage/report-core/skill-observation';
import {
  collectionSourceIds,
  type SourceDetectionResult,
  sanitizeSourceWarningCodes,
  sessionSourceDefinitions,
} from '@ai-usage/report-core/source-control';
import { actualCost, normalizeUsageRow } from '@ai-usage/report-core/usage-row';
import type { WorkThreadLinkInput } from '@ai-usage/report-core/work-thread';
import { querySkillObservationDataset } from '@ai-usage/report-data/skill-observation-read';
import {
  initializeUsageStore,
  queryClaudeDesktopSessions,
  queryLatestExecutorObservations,
  queryLatestProviderQuotaObservations,
  queryReportRows,
  querySessionLaunchEdges,
  querySkillObservations,
  queryWorkThreadLinks,
  setUsageStoreConnectionsForTesting,
  usageStorePath,
} from '@ai-usage/usage-store/testing';
import {
  applyWorkThreadCommand,
  importPullRequestObservations,
  publishServedReportRevision,
  queryCodexWorkObservations,
  queryJiraIntake,
  queryJiraSyncState,
  queryLatestCheckoutStatusObservations,
  queryLatestJiraIssueObservations,
  queryLatestPullRequestObservations,
  queryProviderQuotaSourceState,
  queryUsageStoreGenerations,
  queryWorkFactRunStates,
  queryWorkThreadsPage,
  updateUsageMachineLabel,
} from '@ai-usage/usage-store/writer';
import { Console, Duration, Effect, Exit } from 'effect';
import { createDesktopWakeLedger, decideDesktopWake } from './desktop-work-fact-wake';
import { stageCursorUsageExport } from './input-file';
import {
  createScheduledSourceRegistry,
  createSessionSource,
  prepareSkillObservationImport,
  pullRequestRunWarnings,
  type ScheduledSource,
  type SourceRunContext,
  SourceRunError,
} from './source-adapters';
import { sanitizeWarnings } from './source-control-state';
import {
  isolatedSourceOptions,
  isReviewThreadsFixtureRead,
  reviewThreadsFixtureArgs,
  reviewThreadsFixtureResponse,
} from './source-test-fixtures';
import { sanitizeSourceWarnings } from './source-warnings';

const machine = { id: 'machine-a', label: 'Machine A' };
const SECRET_LIKE_VARIABLE = /TOKEN|SECRET/i;

afterEach(() => {
  setClaudeSkillObservationCeilingForTesting(null);
});

const createRegistry = async (home: string, options: Parameters<typeof createScheduledSourceRegistry>[0] = {}) =>
  Effect.runPromise(
    createScheduledSourceRegistry({ ...isolatedSourceOptions, machine, ...options }).pipe(
      Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home)),
    ),
  );

const writeClaudeSession = (home: string, inputTokens = 10): void => {
  const directory = path.join(home, '.claude', 'projects', '-work-project');
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    path.join(directory, 'session-1.jsonl'),
    `${JSON.stringify({
      cwd: '/work/project',
      message: {
        content: [],
        id: 'message-1',
        model: 'claude-sonnet-4-6',
        usage: {
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          input_tokens: inputTokens,
          output_tokens: 5,
        },
      },
      requestId: 'request-1',
      timestamp: '2026-07-16T10:00:00.000Z',
      type: 'assistant',
    })}\n`,
  );
};

const removeStoreFiles = (dbPath: string): void => {
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(`${dbPath}${suffix}`, { force: true });
  }
};

/**
 * A transcript that both produces a usage row and declares a skill invocation,
 * so one source run exercises the row write and the observation write together.
 */
const writeClaudeSkillSession = (home: string, skillNames: readonly string[] = ['improve']): void => {
  const directory = path.join(home, '.claude', 'projects', '-home-alex-Projects-report');
  mkdirSync(directory, { recursive: true });
  const cwd = '/home/alex/Projects/report';
  const events = [
    {
      cwd,
      message: { content: [{ text: 'audit the release', type: 'text' }], role: 'user' },
      sessionId: 'skill-session-1',
      timestamp: '2026-07-16T10:00:00.000Z',
      type: 'user',
      uuid: 'user-1',
    },
    {
      cwd,
      message: {
        content: skillNames.map((skill, index) => ({
          id: index === 0 ? 'toolu_managed' : `toolu_${index}`,
          input: { args: 'Northwind audit', skill },
          name: 'Skill',
          type: 'tool_use',
        })),
        id: 'message-1',
        model: 'claude-sonnet-4-6',
        role: 'assistant',
        usage: { cache_creation_input_tokens: 0, cache_read_input_tokens: 0, input_tokens: 10, output_tokens: 5 },
      },
      parentUuid: 'user-1',
      requestId: 'request-1',
      sessionId: 'skill-session-1',
      timestamp: '2026-07-16T10:00:01.000Z',
      type: 'assistant',
      uuid: 'assistant-1',
    },
    {
      cwd,
      isMeta: true,
      message: {
        content: [{ text: 'Base directory for this skill: /home/alex/.claude/skills/improve', type: 'text' }],
        role: 'user',
      },
      sessionId: 'skill-session-1',
      sourceToolUseID: 'toolu_managed',
      timestamp: '2026-07-16T10:00:02.000Z',
      type: 'user',
      uuid: 'meta-1',
    },
  ];
  writeFileSync(
    path.join(directory, 'skill-session-1.jsonl'),
    `${events.map((event) => JSON.stringify(event)).join('\n')}\n`,
  );
};

/** Two Claude Desktop registry files: one complete blocked root, one of an unknown shape. */
const writeClaudeDesktopRegistry = (home: string): void => {
  const directory = path.join(home, '.config', 'Claude', 'claude-code-sessions', 'account-a', 'org-a');
  mkdirSync(directory, { recursive: true });
  const base = {
    cliSessionId: 'cli-desktop-root',
    createdAt: Date.UTC(2026, 9, 20, 9),
    cwd: '/home/fixture/work/project',
    isArchived: false,
    lastActivityAt: Date.UTC(2026, 9, 20, 11),
    title: 'Fixture: desktop root',
    titleSource: 'auto',
  };
  writeFileSync(
    path.join(directory, 'local_desktop-root.json'),
    JSON.stringify({
      ...base,
      backgroundTaskSuggestions: [
        {
          createdAt: Date.UTC(2026, 9, 20, 10),
          id: 'task_1',
          prompt: 'PRIVATE_DESKTOP_PROMPT_SENTINEL',
          title: 'Fixture proposal',
          tldr: 'tldr',
        },
      ],
      postTurnSummary: {
        needs_action: 'Decide whether to open the pull request.',
        status_category: 'blocked',
        status_detail: 'Waiting on a decision.',
        summarizes_uuid: 'uuid-1',
      },
      sessionId: 'local_desktop-root',
    }),
  );
  writeFileSync(
    path.join(directory, 'local_desktop-unknown.json'),
    JSON.stringify({
      ...base,
      cliSessionId: 'cli-desktop-unknown',
      lastActivityAt: Date.UTC(2026, 9, 20, 10),
      postTurnSummary: { status_category: 'waiting_for_person', status_detail: 'x' },
      sessionId: 'local_desktop-unknown',
    }),
  );
};

const progressContext = (progress: unknown[]): SourceRunContext => ({
  reportProgress: (update) =>
    Effect.sync(() => {
      progress.push(update);
    }),
});

const skillObservation = (overrides: Partial<SkillObservation> = {}): SkillObservation => ({
  argsPresent: true,
  harnessKey: 'codex',
  observationKey: 'observation-1',
  observedAt: '2026-08-20T10:00:00.000Z',
  projectPath: '/work/project',
  resolvedPath: '/home/alex/.codex/skills/improve',
  sessionId: 'session-1',
  skillName: 'improve',
  success: true,
  tier: 'declared',
  ...overrides,
});

describe('skill observation import preparation', () => {
  test('applies the age cutoff only to exposure before the bounded write batch', () => {
    const prepared = prepareSkillObservationImport({
      completeness: completeSkillObservationCollection(),
      maximumObservations: 3,
      minimumExposureObservedAt: '2026-08-01T00:00:00.000Z',
      observations: [
        skillObservation({ observationKey: 'historical-declared', observedAt: '2025-01-01T00:00:00.000Z' }),
        skillObservation({
          observationKey: 'historical-inferred',
          observedAt: '2025-01-02T00:00:00.000Z',
          tier: 'inferred',
        }),
        skillObservation({
          observationKey: 'expired-exposure',
          observedAt: '2025-01-03T00:00:00.000Z',
          tier: 'exposed',
        }),
        skillObservation({ observationKey: 'current-exposure', tier: 'exposed' }),
      ],
    });

    expect(prepared.observations.map(({ observationKey }) => observationKey)).toEqual([
      'historical-declared',
      'historical-inferred',
      'current-exposure',
    ]);
    expect(prepared.completeness).toEqual(completeSkillObservationCollection());
  });

  test('spends a saturated batch on invocation evidence before exposure', () => {
    const prepared = prepareSkillObservationImport({
      completeness: completeSkillObservationCollection(),
      maximumObservations: 2,
      minimumExposureObservedAt: '2026-08-01T00:00:00.000Z',
      observations: [
        skillObservation({
          observationKey: 'exposed-newest',
          observedAt: '2026-08-29T00:00:00.000Z',
          tier: 'exposed',
        }),
        skillObservation({ observationKey: 'declared', observedAt: '2026-08-20T00:00:00.000Z' }),
        skillObservation({
          observationKey: 'inferred',
          observedAt: '2026-08-21T00:00:00.000Z',
          tier: 'inferred',
        }),
      ],
    });

    expect(prepared.observations.map(({ observationKey }) => observationKey)).toEqual(['inferred', 'declared']);
    expect(prepared.completeness).toEqual({
      exposure: { rejected: 0, truncated: true },
      invocation: { rejected: 0, truncated: false },
    });
  });

  test('reports when invocation evidence itself exceeds the batch', () => {
    const prepared = prepareSkillObservationImport({
      completeness: completeSkillObservationCollection(),
      maximumObservations: 1,
      minimumExposureObservedAt: '2026-08-01T00:00:00.000Z',
      observations: [
        skillObservation({ observationKey: 'declared', observedAt: '2026-08-20T00:00:00.000Z' }),
        skillObservation({
          observationKey: 'inferred-newest',
          observedAt: '2026-08-21T00:00:00.000Z',
          tier: 'inferred',
        }),
      ],
    });

    expect(prepared.observations.map(({ observationKey }) => observationKey)).toEqual(['inferred-newest']);
    expect(prepared.completeness).toEqual({
      exposure: { rejected: 0, truncated: false },
      invocation: { rejected: 0, truncated: true },
    });
  });
});

describe('scheduled source adapters', () => {
  test.each(sessionSourceDefinitions)(
    'collects the catalogue harness from its own input (%j)',
    async ({ id, harnessKey, cadenceMs }) => {
      const home = mkdtempSync(path.join(tmpdir(), 'engine-session-catalogue-'));
      try {
        const registry = await createRegistry(home);
        const source = registry.get(id);
        if (!source) {
          throw new Error(`Missing session source ${id}`);
        }
        expect(source.id).toBe(id);
        expect(Duration.toMillis(source.cadence)).toBe(cadenceMs);
        expect((await Effect.runPromise(source.detect)).availability).toBe('not-detected');
        await seedHarnessHome(home, { harnesses: [harnessKey] });
        expect((await Effect.runPromise(source.detect)).availability).toBe('detected');
        await Effect.runPromise(source.run(progressContext([])));
        const { rows } = await Effect.runPromise(queryReportRows({ dbPath: usageStorePath(home) }));
        expect(rows.length).toBeGreaterThan(0);
        expect(new Set(rows.map(({ harness }) => harness))).toEqual(new Set([HARNESS_METADATA[harnessKey].label]));
      } finally {
        rmSync(home, { force: true, recursive: true });
      }
    },
  );

  test('registers the complete catalogue with independent cadence and detection', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan052-engine-source-adapters-'));
    try {
      writeClaudeSession(home);
      const registry = await createRegistry(home, { codexLiveAvailable: () => false });

      expect([...registry.keys()]).toEqual([...collectionSourceIds]);
      expect(Duration.toMillis(registry.get('claude.sessions')?.cadence ?? Duration.zero)).toBe(60_000);
      expect(Duration.toMillis(registry.get('codex.usage-limits')?.cadence ?? Duration.zero)).toBe(300_000);
      expect(
        (await Effect.runPromise(registry.get('claude.sessions')?.detect ?? Effect.die('missing'))).availability,
      ).toBe('detected');
      expect(
        (await Effect.runPromise(registry.get('opencode.sessions')?.detect ?? Effect.die('missing'))).availability,
      ).toBe('not-detected');
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('observes executor capabilities through injected seams and stores them without a publication', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan052-engine-executors-'));
    try {
      const spawned: string[] = [];
      const now = new Date('2026-10-21T21:00:00.000Z');
      const registry = await createRegistry(home, {
        executorObservation: {
          run: (spec) => {
            spawned.push(`${spec.command} ${spec.args.join(' ')}`);
            if (spec.command === 'claude') {
              return Promise.resolve(
                spec.args[0] === '--version'
                  ? { exitCode: 0, stdout: '2.1.303 (Claude Code)\n' }
                  : { exitCode: 0, stdout: JSON.stringify({ loggedIn: true, email: 'hidden@example.test' }) },
              );
            }
            return Promise.resolve({ exitCode: 1, stdout: '' });
          },
          which: (command) => (command === 'claude' ? '/usr/bin/claude' : null),
        },
        now: () => now,
      });
      const source = registry.get('executors.capabilities');
      expect(Duration.toMillis(source?.cadence ?? Duration.zero)).toBe(900_000);
      expect((await Effect.runPromise(source?.detect ?? Effect.die('missing'))).availability).toBe('detected');
      const progress: unknown[] = [];
      const result = await Effect.runPromise(source?.run(progressContext(progress)) ?? Effect.die('missing'));
      expect(result).toEqual({ changed: false, inputCount: 2, outputCount: 2, warnings: [] });
      // The missing Codex binary is observed, not probed.
      expect(spawned).toEqual(['claude --version', 'claude auth status']);

      const stored = await Effect.runPromise(
        queryLatestExecutorObservations({ dbPath: usageStorePath(home), machineId: machine.id }),
      );
      expect(stored.skipped).toBe(0);
      expect(stored.observations).toEqual([
        {
          // Only the hash of the reported account reaches the store (ADR 0057).
          accountFingerprint: claudeAccountFingerprint({ email: 'hidden@example.test' }) ?? 'missing',
          authEvidence: 'claude auth status exit 0 loggedIn=true',
          authMethod: null,
          authState: 'logged-in',
          binaryPath: '/usr/bin/claude',
          harness: 'claude-code',
          machineId: machine.id,
          observedAt: now.toISOString(),
          outcome: 'observed',
          version: '2.1.303 (Claude Code)',
        },
        {
          authEvidence: 'codex binary not found on PATH',
          authMethod: null,
          authState: 'unknown',
          binaryPath: null,
          harness: 'codex',
          machineId: machine.id,
          observedAt: now.toISOString(),
          outcome: 'unavailable',
          version: null,
        },
      ]);
      expect(JSON.stringify(stored)).not.toContain('hidden@example.test');

      const withoutBinaries = await createRegistry(home, { executorObservation: { which: () => null } });
      expect(
        (await Effect.runPromise(withoutBinaries.get('executors.capabilities')?.detect ?? Effect.die('missing')))
          .availability,
      ).toBe('not-detected');
      const unavailable = await Effect.runPromise(
        withoutBinaries.get('executors.capabilities')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      expect(unavailable.unavailable?.code).toBe('run-unavailable');
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('never polls Claude for quota on a home that has never run it', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan052-engine-claude-quota-'));
    try {
      // The executable being installed is not consent to open a session. Against a profile with no
      // Claude history, opening one waits on an onboarding prompt, which would stall every isolated
      // environment — test sandboxes included — for the whole collection timeout.
      const withoutHistory = await createRegistry(home, { claudeLiveAvailable: () => true });
      expect(
        (await Effect.runPromise(withoutHistory.get('claude.usage-limits')?.detect ?? Effect.die('missing')))
          .availability,
      ).toBe('not-detected');

      writeClaudeSession(home);
      const withHistory = await createRegistry(home, { claudeLiveAvailable: () => true });
      expect(
        (await Effect.runPromise(withHistory.get('claude.usage-limits')?.detect ?? Effect.die('missing'))).availability,
      ).toBe('detected');

      const withoutBinary = await createRegistry(home, { claudeLiveAvailable: () => false });
      expect(
        (await Effect.runPromise(withoutBinary.get('claude.usage-limits')?.detect ?? Effect.die('missing')))
          .availability,
      ).toBe('not-detected');
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('polls OpenCode for quota only with the CLI and a local OpenCode store', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-opencode-quota-'));
    try {
      const detect = async (registry: Awaited<ReturnType<typeof createRegistry>>) =>
        (await Effect.runPromise(registry.get('opencode.usage-limits')?.detect ?? Effect.die('missing'))).availability;
      expect(await detect(await createRegistry(home, { opencodeLiveAvailable: () => true }))).toBe('not-detected');

      const store = path.join(home, '.local', 'share', 'opencode');
      mkdirSync(store, { recursive: true });
      writeFileSync(path.join(store, 'opencode.db'), '');
      expect(await detect(await createRegistry(home, { opencodeLiveAvailable: () => true }))).toBe('detected');
      expect(await detect(await createRegistry(home, { opencodeLiveAvailable: () => false }))).toBe('not-detected');
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('fails the OpenCode quota read as unsupported when no engine-owned helper directory was given', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-opencode-quota-no-helper-directory-'));
    try {
      const store = path.join(home, '.local', 'share', 'opencode');
      mkdirSync(store, { recursive: true });
      writeFileSync(path.join(store, 'opencode.db'), '');
      await Effect.runPromise(initializeUsageStore({ dbPath: usageStorePath(home) }));
      // No `quotaHelperDirectory`: the live read must fail as `unsupported`, never fall back to a default directory.
      const registry = await createRegistry(home, {
        now: () => new Date('2026-07-16T10:00:00.000Z'),
        opencodeLiveAvailable: () => true,
      });
      const source = registry.get('opencode.usage-limits');
      if (!source) {
        throw new Error('Quota source is missing');
      }

      const result = await Effect.runPromise(source.run(progressContext([])));
      const state = await Effect.runPromise(
        queryProviderQuotaSourceState({
          cursorKey: 'refresh',
          dbPath: usageStorePath(home),
          machineId: machine.id,
          providerKey: 'opencode',
          sourceKey: 'opencode-usage-limits',
        }),
      );

      expect(result.warnings).toContainEqual({
        code: 'provider-warning',
        message: 'The OpenCode CLI is unavailable, so stored quota history may be stale.',
      });
      expect(state).toMatchObject({ lastSuccessAt: null });
      expect(state?.lastAttemptAt).not.toBeNull();
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('starts no quota helper without an engine-owned directory, and starts both in it when given', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-quota-helper-directory-'));
    try {
      writeClaudeSession(home);
      const store = path.join(home, '.local', 'share', 'opencode');
      mkdirSync(store, { recursive: true });
      writeFileSync(path.join(store, 'opencode.db'), '');
      await Effect.runPromise(initializeUsageStore({ dbPath: usageStorePath(home) }));
      const claudeDirectories: string[] = [];
      const openCodeDirectories: (string | undefined)[] = [];
      // Both seams fail like an absent CLI, so a helper that does start never reaches a real harness.
      const quotaHelperProcesses = {
        openClaudeQuery: (workingDirectory: string) => {
          claudeDirectories.push(workingDirectory);
          return Promise.reject(new ClaudeQuotaCollectionError({ message: 'fake', reason: 'unsupported' }));
        },
        runOpenCode: (input: BoundedProcessOptions) => {
          openCodeDirectories.push(input.cwd);
          return Effect.fail(new BoundedProcessError({ kind: 'unavailable', message: 'fake' }));
        },
      };
      const runQuotaSources = async (quotaHelperDirectory: string | undefined) => {
        const registry = await createRegistry(home, {
          claudeLiveAvailable: () => true,
          now: () => new Date('2026-07-16T10:00:00.000Z'),
          opencodeLiveAvailable: () => true,
          quotaHelperProcesses,
          ...(quotaHelperDirectory === undefined ? {} : { quotaHelperDirectory }),
        });
        for (const id of ['claude.usage-limits', 'opencode.usage-limits'] as const) {
          const source = registry.get(id);
          if (!source) {
            throw new Error(`Quota source ${id} is missing`);
          }
          await Effect.runPromise(source.run(progressContext([])));
        }
      };

      await runQuotaSources(undefined);
      expect(claudeDirectories).toEqual([]);
      expect(openCodeDirectories).toEqual([]);

      const helperDirectory = path.join(home, 'quota-helpers');
      await runQuotaSources(helperDirectory);
      expect(claudeDirectories).toEqual([helperDirectory]);
      expect(openCodeDirectories).toEqual([helperDirectory]);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('normalizes and imports one session source without global enrichment', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan052-engine-source-claude-'));
    try {
      writeClaudeSession(home);
      let now = new Date('2026-07-16T10:00:00.000Z');
      const registry = await createRegistry(home, { now: () => now });
      const source = registry.get('claude.sessions');
      if (!source) {
        throw new Error('Claude source is missing');
      }
      const progress: unknown[] = [];
      const first = await Effect.runPromise(source.run(progressContext(progress)));
      const second = await Effect.runPromise(source.run(progressContext([])));
      now = new Date('2026-07-16T11:00:00.000Z');
      const third = await Effect.runPromise(source.run(progressContext([])));
      const stored = await Effect.runPromise(
        queryReportRows({
          dbPath: usageStorePath(home),
          harnessKeys: ['claude'],
          originMachineIds: [machine.id],
        }),
      );

      expect(first).toMatchObject({ changed: true, inputCount: 1, outputCount: 1, servedProjectionChanged: true });
      expect(second).toMatchObject({ changed: false, inputCount: 1, outputCount: 1, servedProjectionChanged: false });
      expect(third).toMatchObject({ changed: false, inputCount: 1, outputCount: 1, servedProjectionChanged: true });
      expect(progress).toEqual([
        { phase: 'reading' },
        { completed: 1, phase: 'normalizing', total: 1 },
        { completed: 0, phase: 'importing', total: 1 },
      ]);
      expect(stored.rows).toHaveLength(1);
      expect(stored.rows[0]?.rtkSavedTokens).toBeUndefined();
      expect(JSON.stringify(first)).not.toContain(home);

      rmSync(path.join(home, '.claude'), { force: true, recursive: true });
      expect(await Effect.runPromise(source.run(progressContext([])))).toMatchObject({
        changed: false,
        unavailable: { code: 'run-unavailable' },
      });
      expect((await Effect.runPromise(queryReportRows({ dbPath: usageStorePath(home) }))).rows).toHaveLength(1);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('discovers and imports engine-managed Cursor exports without mutating config', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'plan052-engine-source-cursor-import-'));
    try {
      const home = path.join(root, 'home');
      const inboxDirectory = path.join(root, 'state', 'inbox');
      const sourcePath = path.join(root, 'cursor-source.csv');
      const csv = [
        'Date,User,Kind,Model,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Cost',
        '2026-07-30T10:00:00.000Z,user,On-Demand,gpt-5,0,10,0,5,0.01',
      ].join('\n');
      mkdirSync(inboxDirectory, { mode: 0o700, recursive: true });
      writeFileSync(sourcePath, `${csv}\n`, { mode: 0o640 });
      const staged = await stageCursorUsageExport(
        { filePath: sourcePath, kind: 'operator-file' },
        { configCwd: root, inboxDirectory, operatorCwd: root },
      );
      const registry = await createRegistry(home, { configCwd: root });
      const source = registry.get('cursor.sessions');
      if (!source) {
        throw new Error('Cursor source is missing');
      }

      const detection = await Effect.runPromise(source.detect);
      const result = await Effect.runPromise(source.run(progressContext([])));
      const stored = await Effect.runPromise(queryReportRows({ dbPath: usageStorePath(home) }));

      expect(detection.availability).toBe('detected');
      expect(result).toMatchObject({ changed: true, inputCount: 1, outputCount: 1 });
      expect(stored.rows).toHaveLength(1);
      expect(stored.rows[0]).toMatchObject({ harness: 'Cursor', tokIn: 10, tokOut: 5 });
      expect(await Bun.file(staged.path).exists()).toBe(true);
      expect(await Bun.file(sourcePath).text()).toBe(`${csv}\n`);
      expect(await Bun.file(path.join(root, 'ai-usage.config.ts')).exists()).toBe(false);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  // A config that cannot be used fails the Cursor run with that failure as its cause; it never reads as an
  // input that went away, and the other sources of the pass still run.
  test.each([
    ['a home config of the wrong shape', 'home', '{"projectAliases":7}'],
    ['a home config that is not JSON', 'home', '{"projectAliases": fixturetoken'],
    ['a repository config of the wrong shape', 'repo', 'export default { projectAliases: 7 };'],
  ] as const)('fails the Cursor run on %s and still runs the other sources', async (_case, side, content) => {
    const root = mkdtempSync(path.join(tmpdir(), 'engine-source-cursor-config-'));
    try {
      const home = path.join(root, 'home');
      const storage = createLocalHistoryStorage(home);
      writeClaudeSession(home);
      const cursorInput = resolvePathCandidates(storage).cursor.stateVscdb[0];
      if (!cursorInput) {
        throw new Error('No Cursor input candidate');
      }
      mkdirSync(path.dirname(cursorInput), { recursive: true });
      writeFileSync(cursorInput, '');
      const configPath = side === 'home' ? aiUsageConfigPath(storage) : repoAiUsageConfigPath(root);
      mkdirSync(path.dirname(configPath), { recursive: true });
      writeFileSync(configPath, content, { mode: 0o600 });
      const registry = await createRegistry(home, { configCwd: root });
      const cursor = registry.get('cursor.sessions');
      const claude = registry.get('claude.sessions');
      if (!(cursor && claude)) {
        throw new Error('A session source is missing');
      }

      const detection = await Effect.runPromise(cursor.detect);
      const exit = await Effect.runPromiseExit(cursor.run(progressContext([])));
      const claudeDetection = await Effect.runPromise(claude.detect);
      const claudeResult = await Effect.runPromise(claude.run(progressContext([])));

      expect(detection).toEqual({
        availability: 'misconfigured',
        reason: { code: 'misconfigured', message: 'The source configuration is invalid.' },
      });
      const failure = Exit.isFailure(exit) ? exit.cause.reasons.find((reason) => reason._tag === 'Fail') : undefined;
      const error = failure?._tag === 'Fail' ? failure.error : exit;
      expect(error).toMatchObject({
        _tag: 'SourceRunError',
        kind: 'config-invalid',
        message: `The ai-usage config is invalid: ${configPath}`,
        sourceId: 'cursor.sessions',
      });
      const cause = error instanceof SourceRunError ? error.cause : undefined;
      expect(cause).toBeInstanceOf(LocalHistoryError);
      expect(cause).toMatchObject({ path: configPath });
      expect(claudeDetection.availability).toBe('detected');
      expect(claudeResult).toMatchObject({ changed: true, inputCount: 1 });
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  // A managed export the engine refuses is not a missing input either: the Cursor run fails with that refusal
  // as its cause, and the other sources of the pass still run.
  test('fails the Cursor run on a refused managed export and still runs the other sources', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'engine-source-cursor-managed-'));
    try {
      const home = path.join(root, 'home');
      writeClaudeSession(home);
      const exportDirectory = path.join(root, '.ai-usage', 'cursor-exports');
      mkdirSync(exportDirectory, { mode: 0o700, recursive: true });
      writeFileSync(path.join(exportDirectory, 'notes.csv'), 'fixture\n', { mode: 0o600 });
      const registry = await createRegistry(home, { configCwd: root });
      const cursor = registry.get('cursor.sessions');
      const claude = registry.get('claude.sessions');
      if (!(cursor && claude)) {
        throw new Error('A session source is missing');
      }

      const detection = await Effect.runPromise(cursor.detect);
      const exit = await Effect.runPromiseExit(cursor.run(progressContext([])));
      const claudeResult = await Effect.runPromise(claude.run(progressContext([])));

      expect(detection.availability).toBe('misconfigured');
      const failure = Exit.isFailure(exit) ? exit.cause.reasons.find((reason) => reason._tag === 'Fail') : undefined;
      const error = failure?._tag === 'Fail' ? failure.error : exit;
      expect(error).toMatchObject({
        _tag: 'SourceRunError',
        message: 'The source failed while reading or persisting local data.',
        sourceId: 'cursor.sessions',
      });
      // A refused export is not the ai-usage config: the run is a plain source failure.
      expect(error instanceof SourceRunError ? error.kind : 'not a SourceRunError').toBeUndefined();
      expect(claudeResult).toMatchObject({ changed: true, inputCount: 1 });
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  // The run detects again once the config reads: a config repaired after the detection is a normal run, not
  // an input that went away.
  test('runs Cursor normally when its config is repaired between the detection and the run', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'engine-source-cursor-repaired-'));
    try {
      const home = path.join(root, 'home');
      const inboxDirectory = path.join(root, 'state', 'inbox');
      const sourcePath = path.join(root, 'cursor-source.csv');
      const csv = [
        'Date,User,Kind,Model,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Cost',
        '2026-07-30T10:00:00.000Z,user,On-Demand,gpt-5,0,10,0,5,0.01',
      ].join('\n');
      mkdirSync(inboxDirectory, { mode: 0o700, recursive: true });
      writeFileSync(sourcePath, `${csv}\n`, { mode: 0o640 });
      await stageCursorUsageExport(
        { filePath: sourcePath, kind: 'operator-file' },
        { configCwd: root, inboxDirectory, operatorCwd: root },
      );
      const storage = createLocalHistoryStorage(home);
      const configPath = aiUsageConfigPath(storage);
      mkdirSync(path.dirname(configPath), { recursive: true });
      writeFileSync(configPath, '{}', { mode: 0o600 });
      // The first config read (the run's detection) sees a config of the wrong shape; later reads see it repaired.
      let configReads = 0;
      const repairedAfterFirstRead: typeof storage = {
        ...storage,
        readText: (filePath, ...rest) => {
          if (filePath === configPath) {
            configReads++;
            if (configReads === 1) {
              return Effect.succeed('{"projectAliases":7}');
            }
          }
          return storage.readText(filePath, ...rest);
        },
      };
      const registry = await Effect.runPromise(
        createScheduledSourceRegistry({ ...isolatedSourceOptions, configCwd: root, machine }).pipe(
          Effect.provideService(LocalHistoryStorage, repairedAfterFirstRead),
        ),
      );
      const cursor = registry.get('cursor.sessions');
      if (!cursor) {
        throw new Error('Cursor source is missing');
      }

      const result = await Effect.runPromise(cursor.run(progressContext([])));

      expect(configReads).toBeGreaterThan(1);
      expect(result).toMatchObject({ changed: true, inputCount: 1, outputCount: 1 });
      expect(result.unavailable).toBeUndefined();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  // A config that breaks again after the run re-detected it is still a config failure, never an input that went
  // away: the run fails with the config failure when the next read sees it, and as a source failure otherwise.
  test.each([
    [
      'invalid, then valid, then invalid',
      (read: number) => read !== 2,
      (configPath: string) => ({
        message: `The ai-usage config is invalid: ${configPath}`,
        cause: LocalHistoryError,
      }),
    ],
    [
      'invalid and valid in turn',
      (read: number) => read % 2 === 1,
      (_configPath: string) => ({
        message: 'The source failed while reading or persisting local data.',
        cause: Error,
      }),
    ],
  ] as const)('fails the Cursor run when its config reads %s', async (_case, invalidOnRead, expected) => {
    const root = mkdtempSync(path.join(tmpdir(), 'engine-source-cursor-flipping-'));
    try {
      const home = path.join(root, 'home');
      const storage = createLocalHistoryStorage(home);
      const cursorInput = resolvePathCandidates(storage).cursor.stateVscdb[0];
      if (!cursorInput) {
        throw new Error('No Cursor input candidate');
      }
      mkdirSync(path.dirname(cursorInput), { recursive: true });
      writeFileSync(cursorInput, '');
      const configPath = aiUsageConfigPath(storage);
      mkdirSync(path.dirname(configPath), { recursive: true });
      writeFileSync(configPath, '{}', { mode: 0o600 });
      let configReads = 0;
      const flipping: typeof storage = {
        ...storage,
        readText: (filePath, ...rest) => {
          if (filePath === configPath) {
            configReads++;
            if (invalidOnRead(configReads)) {
              return Effect.succeed('{"projectAliases":7}');
            }
          }
          return storage.readText(filePath, ...rest);
        },
      };
      const registry = await Effect.runPromise(
        createScheduledSourceRegistry({ ...isolatedSourceOptions, configCwd: root, machine }).pipe(
          Effect.provideService(LocalHistoryStorage, flipping),
        ),
      );
      const cursor = registry.get('cursor.sessions');
      if (!cursor) {
        throw new Error('Cursor source is missing');
      }

      const exit = await Effect.runPromiseExit(cursor.run(progressContext([])));

      expect(configReads).toBeGreaterThan(2);
      const failure = Exit.isFailure(exit) ? exit.cause.reasons.find((reason) => reason._tag === 'Fail') : undefined;
      const error = failure?._tag === 'Fail' ? failure.error : exit;
      const { cause, message } = expected(configPath);
      expect(error).toMatchObject({ _tag: 'SourceRunError', message, sourceId: 'cursor.sessions' });
      expect(error instanceof SourceRunError ? error.cause : undefined).toBeInstanceOf(cause);
      expect(error instanceof SourceRunError ? error.kind : 'not a SourceRunError').toBe(
        cause === LocalHistoryError ? 'config-invalid' : undefined,
      );
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  // The GitHub and Jira runs read the config like Cursor: a config that cannot be used fails the run as a config
  // failure, never as an input that went away, and the other sources of the pass still run.
  test.each([
    ['github.pull-requests', { ghAvailable: () => true }],
    ['jira.issues', { acliAvailable: () => true }],
  ] as const)(
    'fails the %s run on an invalid home config and still runs the other sources',
    async (sourceId, executable) => {
      const root = mkdtempSync(path.join(tmpdir(), 'engine-source-work-fact-config-'));
      try {
        const home = path.join(root, 'home');
        const storage = createLocalHistoryStorage(home);
        writeClaudeSession(home);
        const configPath = aiUsageConfigPath(storage);
        mkdirSync(path.dirname(configPath), { recursive: true });
        writeFileSync(configPath, '{"projectAliases":7}', { mode: 0o600 });
        const registry = await createRegistry(home, { configCwd: root, ...executable });
        const source = registry.get(sourceId);
        const claude = registry.get('claude.sessions');
        if (!(source && claude)) {
          throw new Error('A source is missing');
        }

        const detection = await Effect.runPromise(source.detect);
        const exit = await Effect.runPromiseExit(source.run(progressContext([])));
        const claudeResult = await Effect.runPromise(claude.run(progressContext([])));

        expect(detection.availability).toBe('misconfigured');
        const failure = Exit.isFailure(exit) ? exit.cause.reasons.find((reason) => reason._tag === 'Fail') : undefined;
        const error = failure?._tag === 'Fail' ? failure.error : exit;
        expect(error).toMatchObject({
          _tag: 'SourceRunError',
          kind: 'config-invalid',
          message: `The ai-usage config is invalid: ${configPath}`,
          sourceId,
        });
        const cause = error instanceof SourceRunError ? error.cause : undefined;
        expect(cause).toBeInstanceOf(LocalHistoryError);
        expect(cause).toMatchObject({ path: configPath });
        expect(claudeResult).toMatchObject({ changed: true, inputCount: 1 });
      } finally {
        rmSync(root, { force: true, recursive: true });
      }
    },
  );

  // A config repaired between the run's detection and its second read is a normal run: here the repaired config
  // disables the source, so the run records the policy instead of calling the CLI.
  test.each([
    ['github.pull-requests', { ghAvailable: () => true }, '{"github":{"enabled":false}}'],
    ['jira.issues', { acliAvailable: () => true }, '{"jira":{"enabled":false}}'],
  ] as const)(
    'runs %s as detected when its config is repaired after the run detected it',
    async (sourceId, executable, repaired) => {
      const root = mkdtempSync(path.join(tmpdir(), 'engine-source-work-fact-repaired-'));
      try {
        const home = path.join(root, 'home');
        const storage = createLocalHistoryStorage(home);
        const configPath = aiUsageConfigPath(storage);
        mkdirSync(path.dirname(configPath), { recursive: true });
        writeFileSync(configPath, repaired, { mode: 0o600 });
        let configReads = 0;
        const repairedAfterFirstRead: typeof storage = {
          ...storage,
          readText: (filePath, ...rest) => {
            if (filePath === configPath) {
              configReads++;
              if (configReads === 1) {
                return Effect.succeed('{"projectAliases":7}');
              }
            }
            return storage.readText(filePath, ...rest);
          },
        };
        const registry = await Effect.runPromise(
          createScheduledSourceRegistry({ ...isolatedSourceOptions, ...executable, configCwd: root, machine }).pipe(
            Effect.provideService(LocalHistoryStorage, repairedAfterFirstRead),
          ),
        );
        const source = registry.get(sourceId);
        if (!source) {
          throw new Error('The source is missing');
        }

        const result = await Effect.runPromise(source.run(progressContext([])));

        expect(configReads).toBeGreaterThan(1);
        expect(result.unavailable?.code).toBe('policy-disabled');
      } finally {
        rmSync(root, { force: true, recursive: true });
      }
    },
  );

  // A config valid when the run detects the source and broken when the run body reads it again is a config failure
  // too, never a plain run failure.
  test.each([
    ['github.pull-requests', { ghAvailable: () => true }],
    ['jira.issues', { acliAvailable: () => true }],
  ] as const)('fails the %s run when its config breaks after the run detected it', async (sourceId, executable) => {
    const root = mkdtempSync(path.join(tmpdir(), 'engine-source-work-fact-broken-'));
    try {
      const home = path.join(root, 'home');
      const storage = createLocalHistoryStorage(home);
      const configPath = aiUsageConfigPath(storage);
      mkdirSync(path.dirname(configPath), { recursive: true });
      writeFileSync(configPath, '{}', { mode: 0o600 });
      let configReads = 0;
      const brokenAfterFirstRead: typeof storage = {
        ...storage,
        readText: (filePath, ...rest) => {
          if (filePath === configPath) {
            configReads++;
            if (configReads > 1) {
              return Effect.succeed('{"projectAliases":7}');
            }
          }
          return storage.readText(filePath, ...rest);
        },
      };
      const registry = await Effect.runPromise(
        createScheduledSourceRegistry({ ...isolatedSourceOptions, ...executable, configCwd: root, machine }).pipe(
          Effect.provideService(LocalHistoryStorage, brokenAfterFirstRead),
        ),
      );
      const source = registry.get(sourceId);
      if (!source) {
        throw new Error('The source is missing');
      }
      configReads = 0;

      const exit = await Effect.runPromiseExit(source.run(progressContext([])));

      expect(configReads).toBe(2);
      const failure = Exit.isFailure(exit) ? exit.cause.reasons.find((reason) => reason._tag === 'Fail') : undefined;
      const error = failure?._tag === 'Fail' ? failure.error : exit;
      expect(error).toMatchObject({
        _tag: 'SourceRunError',
        kind: 'config-invalid',
        message: `The ai-usage config is invalid: ${configPath}`,
        sourceId,
      });
      expect(error instanceof SourceRunError ? error.cause : undefined).toMatchObject({ path: configPath });
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test('enriches the complete stored local row set without clearing prior facts', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan052-engine-source-rtk-'));
    try {
      writeClaudeSession(home);
      const rtkPath = path.join(home, '.local', 'share', 'rtk', 'history.db');
      mkdirSync(path.dirname(rtkPath), { recursive: true });
      const { Database } = await import('bun:sqlite');
      const db = new Database(rtkPath);
      db.exec(`
        CREATE TABLE commands (
          timestamp TEXT,
          project_path TEXT,
          input_tokens INTEGER,
          output_tokens INTEGER,
          saved_tokens INTEGER
        )
      `);
      db.query('INSERT INTO commands VALUES (?, ?, ?, ?, ?)').run('2026-07-16T10:00:30.000Z', '/work/project', 4, 2, 9);
      db.close();

      const registry = await createRegistry(home);
      await Effect.runPromise(registry.get('claude.sessions')?.run(progressContext([])) ?? Effect.die('missing'));
      const result = await Effect.runPromise(
        registry.get('rtk.savings')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      const stored = await Effect.runPromise(queryReportRows({ dbPath: usageStorePath(home) }));

      expect(result).toMatchObject({ changed: true, inputCount: 1, outputCount: 1 });
      expect(stored.rows[0]).toMatchObject({
        rtkCommandCount: 1,
        rtkInputTokens: 4,
        rtkOutputTokens: 2,
        rtkSavedTokens: 9,
      });
      await Effect.runPromise(registry.get('claude.sessions')?.run(progressContext([])) ?? Effect.die('missing'));
      writeClaudeSession(home, 11);
      await Effect.runPromise(registry.get('claude.sessions')?.run(progressContext([])) ?? Effect.die('missing'));
      const afterBaseReimports = await Effect.runPromise(queryReportRows({ dbPath: usageStorePath(home) }));
      expect(afterBaseReimports.rows[0]).toMatchObject({ rtkSavedTokens: 9, tokIn: 11 });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('owns live and backfill quota substeps behind one source', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan052-engine-source-quota-'));
    try {
      await Effect.runPromise(initializeUsageStore({ dbPath: usageStorePath(home) }));
      const liveSource: ProviderQuotaBatchSource = {
        collect: (request) =>
          Effect.succeed({
            checkpoints: [],
            hasMore: false,
            observations: [
              {
                accountScope: null,
                machineId: request.machineId,
                machineLabel: request.machineLabel ?? null,
                observedAt: (request.observedAt ?? new Date()).toISOString(),
                plan: 'plus',
                providerGeneratedAt: null,
                providerKey: 'codex',
                providerLabel: 'Codex',
                source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
                state: 'ok',
                windows: [],
              },
            ],
            sourceEvents: [],
          }),
      };
      const registry = await createRegistry(home, {
        codexLiveAvailable: () => true,
        now: () => new Date('2026-07-16T10:00:00.000Z'),
        providerQuotaOptions: { backfillSource: null, liveSource },
      });
      const source = registry.get('codex.usage-limits');
      if (!source) {
        throw new Error('Quota source is missing');
      }

      expect((await Effect.runPromise(source.detect)).availability).toBe('detected');
      expect(await Effect.runPromise(source.run(progressContext([])))).toMatchObject({
        changed: true,
        inputCount: 1,
        outputCount: 1,
      });
      const latest = await Effect.runPromise(
        queryLatestProviderQuotaObservations({
          dbPath: usageStorePath(home),
          machineId: machine.id,
          providerKey: 'codex',
        }),
      );
      expect(latest.observations).toHaveLength(1);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('persists skill observations collected alongside the session rows', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan111-engine-source-skill-observations-'));
    try {
      writeClaudeSkillSession(home);
      const registry = await createRegistry(home);
      const source = registry.get('claude.sessions');

      const result = await Effect.runPromise(source?.run(progressContext([])) ?? Effect.die('missing source'));
      const stored = await Effect.runPromise(querySkillObservations({ dbPath: usageStorePath(home) }));

      expect(result).toMatchObject({ changed: true });
      expect(stored.skipped).toBe(0);
      expect(stored.observations).toHaveLength(1);
      expect(stored.observations[0]?.machineId).toBe(machine.id);
      expect(stored.observations[0]?.observation).toMatchObject({
        harnessKey: 'claude',
        resolvedPath: '/home/alex/.claude/skills/improve',
        skillName: 'improve',
        tier: 'declared',
      });
      // The argument text must not survive the trip to the store.
      expect(JSON.stringify(stored.observations)).not.toContain('Northwind');
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('re-checks cancellation before the auxiliary observation write', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan111-engine-source-skill-abort-'));
    try {
      writeClaudeSkillSession(home);
      const registry = await createRegistry(home);
      const source = registry.get('claude.sessions');
      let abortReads = 0;
      const signal = {
        get aborted() {
          abortReads += 1;
          return abortReads >= 3;
        },
      } as AbortSignal;

      const exit = await Effect.runPromiseExit(
        source?.run({ ...progressContext([]), signal }) ?? Effect.die('missing source'),
      );
      const rows = await Effect.runPromise(queryReportRows({ dbPath: usageStorePath(home) }));
      const observations = await Effect.runPromise(querySkillObservations({ dbPath: usageStorePath(home) }));
      expect(Exit.isFailure(exit)).toBe(true);
      expect(rows.rows).toHaveLength(1);
      expect(observations.observations).toHaveLength(0);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('a second run of an unchanged source reports no change from its observations', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan111-engine-source-skill-idempotent-'));
    try {
      writeClaudeSkillSession(home);
      const registry = await createRegistry(home);
      const source = registry.get('claude.sessions');
      await Effect.runPromise(source?.run(progressContext([])) ?? Effect.die('missing source'));

      const second = await Effect.runPromise(source?.run(progressContext([])) ?? Effect.die('missing source'));
      const stored = await Effect.runPromise(querySkillObservations({ dbPath: usageStorePath(home) }));

      // Re-importing the same observations must not re-publish the report.
      expect(second).toMatchObject({ changed: false });
      expect(stored.observations).toHaveLength(1);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('persists a producer-side invocation bound through the fresh read model', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan111-engine-source-skill-incomplete-'));
    try {
      setClaudeSkillObservationCeilingForTesting(1);
      writeClaudeSkillSession(home, ['improve', 'review']);
      const registry = await createRegistry(home, { now: () => new Date('2026-08-29T10:00:00.000Z') });
      const source = registry.get('claude.sessions');

      await Effect.runPromise(source?.run(progressContext([])) ?? Effect.die('missing source'));
      const dataset = await Effect.runPromise(
        querySkillObservationDataset({
          dbPath: usageStorePath(home),
          maximumBytes: 2 * 1024 * 1024,
          maximumObservations: 20_000,
          maximumSkills: 4096,
        }),
      );

      expect(dataset.skills.map(({ skillName }) => skillName)).toEqual(['improve']);
      expect(dataset.lowerBound).toBe(true);
      expect(dataset.invocationLowerBound).toBe(true);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('imports the Claude Desktop registry into its own tables, waking a publication only for a title change', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan117-engine-source-desktop-'));
    try {
      const absent = await createRegistry(home, { codexLiveAvailable: () => false });
      expect(
        (await Effect.runPromise(absent.get('claude.desktop-sessions')?.detect ?? Effect.die('missing'))).availability,
      ).toBe('not-detected');

      writeClaudeDesktopRegistry(home);
      const registry = await createRegistry(home, {
        codexLiveAvailable: () => false,
        now: () => new Date('2026-10-20T12:00:00.000Z'),
      });
      const source = registry.get('claude.desktop-sessions');
      expect(Duration.toMillis(source?.cadence ?? Duration.zero)).toBe(60_000);
      expect((await Effect.runPromise(source?.detect ?? Effect.die('missing'))).availability).toBe('detected');

      const progress: unknown[] = [];
      const first = await Effect.runPromise(source?.run(progressContext(progress)) ?? Effect.die('missing source'));
      const stored = await Effect.runPromise(
        queryClaudeDesktopSessions({ dbPath: usageStorePath(home), machineId: machine.id }),
      );

      // The family is outside the served revision except for the title (ADR 0050, amended
      // 2026-12-06): new titled sessions are a report change, and new rows wake the fact producers.
      expect(first).toEqual({
        changed: true,
        inputCount: 2,
        outputCount: 2,
        wake: ['checkouts.status', 'github.pull-requests', 'jira.issues'],
        warnings: [],
      });
      expect(progress.map((update) => (update as { phase: string }).phase)).toEqual([
        'reading',
        'normalizing',
        'importing',
      ]);
      expect(stored.skipped).toBe(0);
      expect(stored.observations.map(({ desktopSessionId, format }) => [desktopSessionId, format])).toEqual([
        ['local_desktop-root', 'claude-desktop-session-v1'],
        ['local_desktop-unknown', 'unsupported'],
      ]);
      expect(stored.observations[0]?.turnSummary?.needsAction).toBe('Decide whether to open the pull request.');
      expect(JSON.stringify(stored)).not.toContain('PRIVATE_DESKTOP_PROMPT_SENTINEL');

      // An unchanged registry wakes nothing.
      const second = await Effect.runPromise(source?.run(progressContext([])) ?? Effect.die('missing source'));
      expect(second).toEqual({ changed: false, inputCount: 2, outputCount: 2, warnings: [] });

      // A turn rewrites the file without touching the title: no report change.
      const rootFile = path.join(
        home,
        '.config',
        'Claude',
        'claude-code-sessions',
        'account-a',
        'org-a',
        'local_desktop-root.json',
      );
      const root = JSON.parse(readFileSync(rootFile, 'utf8')) as Record<string, unknown>;
      writeFileSync(rootFile, JSON.stringify({ ...root, lastActivityAt: Date.UTC(2026, 9, 20, 11, 30) }));
      utimesSync(rootFile, new Date('2026-10-20T11:30:00.000Z'), new Date('2026-10-20T11:30:00.000Z'));
      const turn = await Effect.runPromise(source?.run(progressContext([])) ?? Effect.die('missing source'));
      expect(turn).toMatchObject({ changed: false, outputCount: 2 });

      // A renamed session is: the report names id-titled Claude Sessions with it.
      writeFileSync(rootFile, JSON.stringify({ ...root, title: 'Fixture: renamed root' }));
      utimesSync(rootFile, new Date('2026-10-20T11:40:00.000Z'), new Date('2026-10-20T11:40:00.000Z'));
      const renamed = await Effect.runPromise(source?.run(progressContext([])) ?? Effect.die('missing source'));
      expect(renamed).toMatchObject({ changed: true, outputCount: 2 });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });
});

const SHA = 'f'.repeat(40);
const cleanPorcelain = [
  `# branch.oid ${SHA}`,
  '# branch.head main',
  '# branch.upstream origin/main',
  '# branch.ab +0 -0',
  '',
].join('\n');
const pullRequestView = (repository: string, number: number) =>
  JSON.stringify({
    baseRefName: 'main',
    headRefName: 'feat/work-view',
    isDraft: false,
    mergedAt: null,
    reviewDecision: 'REVIEW_REQUIRED',
    state: 'OPEN',
    statusCheckRollup: [{ __typename: 'CheckRun', conclusion: 'SUCCESS', status: 'COMPLETED' }],
    title: 'Fixture pull request',
    updatedAt: '2026-10-21T18:30:00Z',
    url: `https://github.com/${repository}/pull/${String(number)}`,
  });

/** Answers checkout and bounded pull request reads without spawning anything. */
const fakeWorkFactRunner =
  (calls: BoundedProcessOptions[]): BoundedProcessRunner =>
  (options) => {
    calls.push(options);
    const respond = (stdout: string, exitCode = 0) => Effect.succeed({ durationMs: 1, exitCode, stdout });
    if (options.command === 'git') {
      const subcommand = options.args[options.args.indexOf('-C') + 2];
      return subcommand === 'status' ? respond(cleanPorcelain) : respond('2026-10-20T10:00:00+00:00\n');
    }
    if (options.command === 'gh' && options.args[0] === 'auth' && options.args[1] === 'token') {
      return respond('fixture-token\n');
    }
    if (options.command === 'gh' && options.args[0] === 'search') {
      return respond('[]');
    }
    if (options.command === 'gh' && isReviewThreadsFixtureRead(options.args)) {
      return options.env?.GH_TOKEN ? respond(reviewThreadsFixtureResponse) : respond('', 4);
    }
    if (options.command === 'gh' && options.args[0] === 'pr' && options.args[1] === 'view') {
      return options.env?.GH_TOKEN
        ? respond(pullRequestView(options.args[4] ?? '', Number(options.args[2])))
        : respond('', 4);
    }
    return respond('', 1);
  };

const writeHomeConfig = (home: string, value: unknown): void => {
  const configPath = path.join(home, '.config', 'ai-usage', 'config.json');
  mkdirSync(path.dirname(configPath), { mode: 0o700, recursive: true });
  writeFileSync(configPath, `${JSON.stringify(value)}\n`, { mode: 0o600 });
};

describe('work fact sources', () => {
  test('registers both fact sources with their cadences and detects them by executable presence', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-work-fact-detection-'));
    try {
      const registry = await createRegistry(home, { ghAvailable: () => false, gitAvailable: () => true });
      expect(Duration.toMillis(registry.get('checkouts.status')?.cadence ?? Duration.zero)).toBe(300_000);
      expect(Duration.toMillis(registry.get('github.pull-requests')?.cadence ?? Duration.zero)).toBe(600_000);
      expect(await Effect.runPromise(registry.get('checkouts.status')?.detect ?? Effect.die('missing'))).toEqual({
        availability: 'detected',
        reason: { code: 'none' },
      });
      expect(await Effect.runPromise(registry.get('github.pull-requests')?.detect ?? Effect.die('missing'))).toEqual({
        availability: 'not-detected',
        reason: {
          code: 'input-missing',
          message: 'The GitHub CLI (gh) was not found on PATH, so pull requests cannot be observed.',
        },
      });
      const withoutGit = await createRegistry(home, { ghAvailable: () => true, gitAvailable: () => false });
      expect(
        (await Effect.runPromise(withoutGit.get('checkouts.status')?.detect ?? Effect.die('missing'))).availability,
      ).toBe('not-detected');
      expect(
        (await Effect.runPromise(withoutGit.get('github.pull-requests')?.detect ?? Effect.die('missing'))).availability,
      ).toBe('detected');
      writeHomeConfig(home, { github: { enabled: 'yes' } });
      const misconfigured = await createRegistry(home, { ghAvailable: () => true });
      expect(
        (await Effect.runPromise(misconfigured.get('github.pull-requests')?.detect ?? Effect.die('missing')))
          .availability,
      ).toBe('misconfigured');
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('observes injected checkout paths through the injected runner and records the run', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-work-fact-checkouts-'));
    try {
      const checkoutPath = path.join(home, 'projects', 'example');
      mkdirSync(checkoutPath, { recursive: true });
      const calls: BoundedProcessOptions[] = [];
      const now = new Date('2026-10-21T21:00:00.000Z');
      const registry = await createRegistry(home, {
        gitAvailable: () => true,
        now: () => now,
        workFactInputs: {
          candidateCheckoutPaths: () => Effect.succeed([checkoutPath, `${checkoutPath}/`, path.join(home, 'gone')]),
        },
        workFactProcessRunner: fakeWorkFactRunner(calls),
      });
      const progress: unknown[] = [];
      const result = await Effect.runPromise(
        registry.get('checkouts.status')?.run(progressContext(progress)) ?? Effect.die('missing'),
      );
      expect(result).toEqual({ changed: false, inputCount: 2, outputCount: 2, warnings: [] });
      expect(progress).toEqual([
        { phase: 'discovering' },
        { completed: 0, phase: 'reading', total: 2 },
        { completed: 0, phase: 'importing', total: 2 },
      ]);
      expect(calls.map(({ command }) => command)).toEqual(['git', 'git']);
      const stored = await Effect.runPromise(queryLatestCheckoutStatusObservations({ dbPath: usageStorePath(home) }));
      // Both observations share one instant, so the reader falls back to path order.
      expect(
        stored.items.map(({ latest }) => [latest.checkoutPath, latest.outcome, latest.branch, latest.dirty]),
      ).toEqual([
        [path.join(home, 'gone'), 'missing', null, null],
        [checkoutPath, 'observed', 'main', false],
      ]);
      expect(await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }))).toEqual({
        runs: [
          {
            disabled: false,
            failed: 0,
            machineId: machine.id,
            message: '1 known path no longer exists.',
            outcomeCode: null,
            observed: 1,
            ranAt: canonicalInstantFromDate(now),
            sourceId: 'checkouts.status',
          },
        ],
        skipped: 0,
      });
      expect(JSON.stringify(result)).not.toContain(home);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('counts stale checkout paths separately while retaining real read failures', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-stale-checkouts-'));
    try {
      const names = ['live', 'not-repository', 'timeout', 'git-error'];
      const paths = names.map((name) => path.join(home, name));
      for (const candidate of paths) {
        mkdirSync(candidate);
      }
      paths.push(path.join(home, 'missing'));
      const runner: BoundedProcessRunner = (options) => {
        const checkoutPath = options.args[options.args.indexOf('-C') + 1];
        if (checkoutPath?.endsWith('/not-repository')) {
          return Effect.succeed({ durationMs: 1, exitCode: 128, stdout: '' });
        }
        if (checkoutPath?.endsWith('/timeout')) {
          return Effect.fail(new BoundedProcessError({ kind: 'timed-out', message: 'Fixture timeout' }));
        }
        if (checkoutPath?.endsWith('/git-error')) {
          return Effect.succeed({ durationMs: 1, exitCode: 1, stdout: '' });
        }
        return fakeWorkFactRunner([])(options);
      };
      const registry = await createRegistry(home, {
        gitAvailable: () => true,
        workFactInputs: { candidateCheckoutPaths: () => Effect.succeed(paths) },
        workFactProcessRunner: runner,
      });
      const result = await Effect.runPromise(registry.get('checkouts.status')!.run(progressContext([])));
      expect(result.warnings).toEqual([]);
      const { runs } = await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }));
      expect(runs[0]).toMatchObject({
        observed: 1,
        failed: 2,
        message: '1 known path no longer exists. 1 known path is not a repository.',
      });
      const { items } = await Effect.runPromise(
        queryLatestCheckoutStatusObservations({ dbPath: usageStorePath(home) }),
      );
      expect(items.map(({ latest }) => latest.outcome).sort()).toEqual([
        'invalid',
        'missing',
        'not-a-repository',
        'observed',
        'timeout',
      ]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('existing checkouts precede stale paths under the collection cap and report truncation', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-live-checkout-priority-'));
    try {
      const stale = Array.from({ length: 101 }, (_, index) => path.join(home, `gone-${index}`));
      const live = path.join(home, 'live');
      mkdirSync(live);
      const calls: BoundedProcessOptions[] = [];
      const registry = await createRegistry(home, {
        gitAvailable: () => true,
        workFactInputs: { candidateCheckoutPaths: () => Effect.succeed([...stale, live]) },
        workFactProcessRunner: fakeWorkFactRunner(calls),
      });
      const result = await Effect.runPromise(registry.get('checkouts.status')!.run(progressContext([])));
      expect(result).toMatchObject({ inputCount: 102, outputCount: 100, warnings: [{ code: 'checkouts-truncated' }] });
      expect(calls).toHaveLength(2);
      const { items } = await Effect.runPromise(
        queryLatestCheckoutStatusObservations({ dbPath: usageStorePath(home), limit: 100 }),
      );
      expect(items.find(({ latest }) => latest.checkoutPath === live)?.latest.outcome).toBe('observed');
      const { runs } = await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }));
      expect(runs[0]).toMatchObject({ observed: 1, failed: 0 });
      expect(runs[0]?.message).toContain('100 of 102');
      expect(runs[0]?.message).toContain('99 known paths no longer exist.');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('observes injected pull request links through the injected runner and records the run', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-work-fact-pull-requests-'));
    try {
      const calls: BoundedProcessOptions[] = [];
      const now = new Date('2026-10-21T21:00:00.000Z');
      const registry = await createRegistry(home, {
        ghAvailable: () => true,
        now: () => now,
        workFactInputs: {
          linkedPullRequests: () =>
            Effect.succeed([
              { host: 'github.com', number: 66, repository: 'fixture/project' },
              { host: 'github.com', number: 66, repository: 'fixture/project' },
              { host: 'gitlab.com', number: 3, repository: 'group/project' },
            ]),
        },
        workFactProcessRunner: fakeWorkFactRunner(calls),
      });
      const result = await Effect.runPromise(
        registry.get('github.pull-requests')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      expect(result).toEqual({ changed: false, inputCount: 2, outputCount: 2, warnings: [] });
      expect(
        calls.filter(({ args }) => args[0] === 'pr').map(({ command, args }) => [command, args[0], args[1], args[2]]),
      ).toEqual([['gh', 'pr', 'view', '66']]);
      expect(calls[0]?.env).toMatchObject({ GH_PROMPT_DISABLED: '1' });
      expect(calls[0]?.env?.GH_TOKEN).toBeUndefined();
      expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([
        ['auth', 'token'],
        ['search', 'prs'],
        ['search', 'prs'],
        ['search', 'prs'],
        ['auth', 'token'],
        ['pr', 'view'],
        ['api', 'graphql'],
      ]);
      expect(calls[4]?.args).toEqual(['auth', 'token', '--hostname', 'github.com']);
      expect(calls[5]?.env?.GH_TOKEN).toBe('fixture-token');
      expect(calls[6]?.env?.GH_TOKEN).toBe('fixture-token');
      expect(calls[6]?.args).toEqual(reviewThreadsFixtureArgs('fixture/project', 66));
      const stored = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath: usageStorePath(home) }));
      expect(stored.items.map(({ latest }) => [latest.host, latest.number, latest.outcome, latest.state])).toEqual([
        ['github.com', 66, 'observed', 'OPEN'],
        ['gitlab.com', 3, 'disabled', null],
      ]);
      expect(stored.items.find(({ latest }) => latest.host === 'github.com')?.latest).toMatchObject({
        unresolvedReviewThreads: 2,
        outcomeMessage: null,
      });
      expect(JSON.stringify({ result, stored, args: calls.map(({ args }) => args) })).not.toContain('fixture-token');
      expect((await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }))).runs).toEqual([
        {
          disabled: false,
          failed: 0,
          machineId: machine.id,
          message: null,
          outcomeCode: null,
          observed: 1,
          ranAt: canonicalInstantFromDate(now),
          sourceId: 'github.pull-requests',
        },
      ]);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('a pull-request run opens the usage store writer once for all its writes', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-work-fact-one-writer-'));
    const dbPath = usageStorePath(home);
    try {
      await Effect.runPromise(initializeUsageStore({ dbPath }));
      // A task waiting on the pull request's review, so the run also applies wait observations.
      const created = await Effect.runPromise(
        applyWorkThreadCommand({
          command: {
            commandId: randomUUID(),
            intent: null,
            links: [{ key: 'github.com/fixture/project#66', kind: 'pull-request' }],
            objective: null,
            op: 'create',
            projectLabel: null,
            title: 'Waiting for a review',
          },
          dbPath,
          machineId: machine.id,
          now: '2026-10-21T20:00:00.000Z',
        }),
      );
      if (!created.ok) {
        throw new Error('Failed to create the waiting task fixture');
      }
      const waiting = await Effect.runPromise(
        applyWorkThreadCommand({
          command: {
            acknowledgedRemainders: [],
            commandId: randomUUID(),
            expectedRevision: 1,
            op: 'set-follow-state',
            reason: null,
            threadId: created.threadId,
            to: 'waiting',
            waitingFor: 'A review',
            waitingOn: {
              kind: 'pull-request-review',
              linkKey: 'github.com/fixture/project#66',
              since: canonicalInstantFromDate(new Date('2026-10-21T20:00:00.000Z')),
            },
          },
          dbPath,
          machineId: machine.id,
          now: '2026-10-21T20:00:00.000Z',
        }),
      );
      expect(waiting.ok).toBe(true);
      let writerOpens = 0;
      let writerCloses = 0;
      const processCalls: BoundedProcessOptions[] = [];
      // The commands that ran while the counted writer was open: the unit opens after every gh call.
      const runWhileWriterOpen: string[] = [];
      const fakeRunner = fakeWorkFactRunner(processCalls);
      const registry = await createRegistry(home, {
        ghAvailable: () => true,
        now: () => new Date('2026-10-21T21:00:00.000Z'),
        workFactInputs: {
          linkedPullRequests: () => Effect.succeed([{ host: 'github.com', number: 66, repository: 'fixture/project' }]),
        },
        workFactProcessRunner: (options) =>
          Effect.suspend(() => {
            if (writerOpens > writerCloses) {
              runWhileWriterOpen.push([options.command, ...options.args.slice(0, 2)].join(' '));
            }
            return fakeRunner(options);
          }),
      });
      const { Database } = await import('bun:sqlite');
      // Every writer the run asks for opens a real connection to the store, counted.
      const dispose = setUsageStoreConnectionsForTesting(dbPath, {
        withUsageStoreWriter: (openedPath, use) =>
          Effect.acquireUseRelease(
            Effect.sync(() => {
              writerOpens += 1;
              const db = new Database(openedPath, { create: false, readwrite: true });
              db.exec('PRAGMA busy_timeout = 5000');
              db.exec('PRAGMA foreign_keys = ON');
              return db;
            }),
            (db) => use(db as unknown as Parameters<typeof use>[0]),
            (db) =>
              Effect.sync(() => {
                writerCloses += 1;
                db.close(true);
              }),
          ),
      });
      try {
        const result = await Effect.runPromise(registry.get('github.pull-requests')!.run(progressContext([])));
        expect(result).toEqual({ changed: false, inputCount: 1, outputCount: 1, warnings: [] });
      } finally {
        dispose();
      }
      expect({ writerCloses, writerOpens }).toEqual({ writerCloses: 1, writerOpens: 1 });
      expect(processCalls.some(({ command }) => command === 'gh')).toBe(true);
      expect(runWhileWriterOpen).toEqual([]);
      // The writes of the run all landed: the observation, the task it joined and the run record.
      const stored = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }));
      expect(stored.items.map(({ latest }) => [latest.number, latest.outcome])).toEqual([[66, 'observed']]);
      const threads = await Effect.runPromise(
        queryWorkThreadsPage({ dbPath, query: { cursor: null, limit: 50, project: null, search: null, tab: 'open' } }),
      );
      expect(threads.rows).toHaveLength(1);
      expect((await Effect.runPromise(queryWorkFactRunStates({ dbPath }))).runs).toMatchObject([
        { observed: 1, sourceId: 'github.pull-requests' },
      ]);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('records a disabled run without calling gh when github.enabled is false', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-work-fact-disabled-'));
    try {
      writeHomeConfig(home, { github: { enabled: false } });
      const calls: BoundedProcessOptions[] = [];
      const registry = await createRegistry(home, {
        ghAvailable: () => true,
        workFactInputs: {
          linkedPullRequests: () => Effect.succeed([{ host: 'github.com', number: 66, repository: 'fixture/project' }]),
        },
        workFactProcessRunner: fakeWorkFactRunner(calls),
      });
      const result = await Effect.runPromise(
        registry.get('github.pull-requests')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      expect(result).toEqual({
        changed: false,
        inputCount: 0,
        outputCount: 0,
        unavailable: { code: 'policy-disabled', message: 'github.enabled is false in the local config.' },
        warnings: [],
      });
      expect(calls).toHaveLength(0);
      expect((await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }))).runs).toEqual([
        expect.objectContaining({ disabled: true, sourceId: 'github.pull-requests' }),
      ]);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('passes a configured account token to gh for that owner only', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-work-fact-account-'));
    try {
      writeHomeConfig(home, { github: { accounts: [{ ghUser: 'alice', host: 'github.com', owner: 'Fixture' }] } });
      const calls: BoundedProcessOptions[] = [];
      const runner: BoundedProcessRunner = (options) => {
        if (options.command === 'gh' && options.args[0] === 'auth' && options.args[1] === 'token') {
          calls.push(options);
          return Effect.succeed({
            durationMs: 1,
            exitCode: 0,
            stdout: options.args.includes('--user')
              ? 'PRIVATE_ENGINE_TOKEN_SENTINEL\n'
              : 'ACTIVE_ENGINE_TOKEN_SENTINEL\n',
          });
        }
        return fakeWorkFactRunner(calls)(options);
      };
      const registry = await createRegistry(home, {
        ghAvailable: () => true,
        // One instant for both batches: the reader then orders the stored rows by key, not by clock.
        now: () => new Date('2026-10-21T21:00:00.000Z'),
        workFactInputs: {
          linkedPullRequests: () =>
            Effect.succeed([
              { host: 'github.com', number: 66, repository: 'fixture/project' },
              { host: 'github.com', number: 7, repository: 'other/project' },
            ]),
        },
        workFactProcessRunner: runner,
      });
      const result = await Effect.runPromise(
        registry.get('github.pull-requests')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      expect(result).toMatchObject({ inputCount: 2, outputCount: 2 });
      const ghCalls = calls.map(({ args, env }) => [args.slice(0, 3).join(' '), env?.GH_TOKEN ?? null]);
      // Each account's batch receives its own resolved token; no configured token leaks to the active account.
      expect(ghCalls).toEqual([
        ['auth token --user', null],
        ['search prs --author=@me', 'PRIVATE_ENGINE_TOKEN_SENTINEL'],
        ['search prs user-review-requested:@me', 'PRIVATE_ENGINE_TOKEN_SENTINEL'],
        ['search prs --review-requested=@me', 'PRIVATE_ENGINE_TOKEN_SENTINEL'],
        ['auth token --user', null],
        ['pr view 66', 'PRIVATE_ENGINE_TOKEN_SENTINEL'],
        ['api graphql -f', 'PRIVATE_ENGINE_TOKEN_SENTINEL'],
        ['auth token --hostname', null],
        ['pr view 7', 'ACTIVE_ENGINE_TOKEN_SENTINEL'],
        ['api graphql -f', 'ACTIVE_ENGINE_TOKEN_SENTINEL'],
      ]);
      const stored = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath: usageStorePath(home) }));
      expect(calls.filter(({ args }) => args[0] === 'api').map(({ args }) => args)).toEqual([
        reviewThreadsFixtureArgs('fixture/project', 66),
        reviewThreadsFixtureArgs('other/project', 7),
      ]);
      expect(stored.items.map(({ latest }) => [latest.unresolvedReviewThreads, latest.outcomeMessage])).toEqual([
        [2, null],
        [2, null],
      ]);
      expect(stored.items.map(({ latest }) => [latest.number, latest.accountLabel])).toEqual([
        [66, 'alice'],
        [7, null],
      ]);
      expect(JSON.stringify(stored)).not.toContain('PRIVATE_ENGINE_TOKEN_SENTINEL');
      expect(JSON.stringify(stored)).not.toContain('ACTIVE_ENGINE_TOKEN_SENTINEL');
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('observes the checkouts and pull requests active Desktop sessions declared, ahead of injected ones', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-work-fact-desktop-'));
    try {
      const now = new Date('2026-10-21T21:00:00.000Z');
      const checkoutPath = path.join(home, 'projects', 'example');
      const worktreePath = path.join(checkoutPath, '.claude', 'worktrees', 'wt-1');
      const oldPath = path.join(home, 'projects', 'old');
      const injectedPath = path.join(home, 'projects', 'injected');
      for (const directory of [worktreePath, oldPath, injectedPath]) {
        mkdirSync(directory, { recursive: true });
      }
      writeClaudeDesktopWorkRegistry(home, { checkoutPath, now, oldPath, worktreePath });
      const calls: BoundedProcessOptions[] = [];
      const registry = await createRegistry(home, {
        ghAvailable: () => true,
        gitAvailable: () => true,
        now: () => now,
        workFactInputs: {
          candidateCheckoutPaths: () => Effect.succeed([injectedPath, checkoutPath]),
          linkedPullRequests: () => Effect.succeed([{ host: 'github.com', number: 70, repository: 'fixture/project' }]),
        },
        workFactProcessRunner: fakeWorkFactRunner(calls),
      });
      // The registry reaches the store through the Desktop source itself, as in the engine.
      const imported = await Effect.runPromise(
        registry.get('claude.desktop-sessions')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      expect(imported).toMatchObject({ inputCount: 3, outputCount: 3 });

      const checkouts = await Effect.runPromise(
        registry.get('checkouts.status')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      // Child (30 min ago) before root (1 h ago), the old session outside the window; the injected
      // duplicate of the child's checkout is one path; `git` runs status and log per checkout.
      expect(checkouts).toEqual({ changed: false, inputCount: 3, outputCount: 3, warnings: [] });
      const gitPaths = calls.filter(({ command }) => command === 'git').map(({ args }) => args[args.indexOf('-C') + 1]);
      expect(gitPaths).toEqual([checkoutPath, checkoutPath, worktreePath, worktreePath, injectedPath, injectedPath]);
      expect(gitPaths).not.toContain(oldPath);

      calls.length = 0;
      const pullRequests = await Effect.runPromise(
        registry.get('github.pull-requests')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      expect(pullRequests).toEqual({ changed: false, inputCount: 3, outputCount: 3, warnings: [] });
      expect(
        calls.filter(({ args }) => args[0] === 'pr').map(({ args }) => [args[0], args[1], args[2], args[4]]),
      ).toEqual([
        ['pr', 'view', '67', 'fixture/project'],
        ['pr', 'view', '66', 'fixture/project'],
        ['pr', 'view', '70', 'fixture/project'],
      ]);
      const stored = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath: usageStorePath(home) }));
      expect(stored.items.map(({ latest }) => latest.number).sort((left, right) => left - right)).toEqual([66, 67, 70]);
      expect(JSON.stringify(stored)).not.toContain('#99');
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('does not re-observe a mixed-case declared pull request whose latest stored read showed it merged', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-work-fact-merged-'));
    try {
      const now = new Date('2026-10-21T21:00:00.000Z');
      const checkoutPath = path.join(home, 'projects', 'example');
      const worktreePath = path.join(checkoutPath, '.claude', 'worktrees', 'wt-1');
      mkdirSync(worktreePath, { recursive: true });
      writeClaudeDesktopWorkRegistry(home, {
        checkoutPath,
        now,
        oldPath: path.join(home, 'old'),
        repository: 'Fixture/Project',
        worktreePath,
      });
      const calls: BoundedProcessOptions[] = [];
      const registry = await createRegistry(home, {
        ghAvailable: () => true,
        gitAvailable: () => true,
        now: () => now,
        workFactProcessRunner: fakeWorkFactRunner(calls),
      });
      await Effect.runPromise(
        registry.get('claude.desktop-sessions')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      const stored = (number: number, overrides: Record<string, unknown>) => ({
        accountLabel: null,
        baseRef: 'main',
        checksRollup: 'success',
        draft: false,
        headRef: `feat/pr-${String(number)}`,
        host: 'github.com',
        machineId: machine.id,
        mergedAt: null,
        number,
        observedAt: '2026-10-21T20:00:00.000Z',
        outcome: 'observed',
        outcomeMessage: null,
        repository: 'Fixture/Project',
        reviewDecision: null,
        state: 'OPEN',
        title: 'Fixture pull request',
        updatedAt: '2026-10-21T19:00:00.000Z',
        url: `https://github.com/Fixture/Project/pull/${String(number)}`,
        ...overrides,
      });
      // #66 was last seen merged; #67 was seen open and then could not be read: only #67 is live.
      const { threadId } = await createLinkedThread(home, [
        { kind: 'pull-request', key: 'github.com/fixture/project#66' },
      ]);
      await Effect.runPromise(
        importPullRequestObservations({
          dbPath: usageStorePath(home),
          observations: [
            stored(66, {
              history: { complete: true, items: [] },
              mergedAt: '2026-10-21T19:30:00.000Z',
              state: 'MERGED',
            }),
            stored(67, {}),
            stored(67, {
              baseRef: null,
              checksRollup: null,
              draft: null,
              headRef: null,
              observedAt: '2026-10-21T20:30:00.000Z',
              outcome: 'network',
              outcomeMessage: 'gh exited 1',
              state: null,
              title: null,
              updatedAt: null,
              url: null,
            }),
          ],
        }),
      );

      const pullRequests = await Effect.runPromise(
        registry.get('github.pull-requests')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      expect(pullRequests).toEqual({ changed: false, inputCount: 1, outputCount: 1, warnings: [] });
      expect(
        calls.filter(({ args }) => args[0] === 'pr').map(({ args }) => [args[0], args[1], args[2], args[4]]),
      ).toEqual([['pr', 'view', '67', 'Fixture/Project']]);
      const latest = await Effect.runPromise(
        queryLatestPullRequestObservations({ dbPath: usageStorePath(home), machineId: machine.id }),
      );
      expect(
        latest.items.map(({ latest: item }) => [item.number, item.outcome, item.state, item.observedAt]).sort(),
      ).toEqual([
        [66, 'observed', 'MERGED', canonicalInstantFromDate(new Date('2026-10-21T20:00:00.000Z'))],
        [67, 'observed', 'OPEN', canonicalInstantFromDate(now)],
      ]);
      const links = await Effect.runPromise(
        queryWorkThreadLinks({ dbPath: usageStorePath(home), threadIds: [threadId] }),
      );
      expect(links.find(({ kind }) => kind === 'session')).toMatchObject({
        key: 'session:machine-a/claude/cli-desktop-work-root',
        provenance: 'declared',
      });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });
});

/**
 * Three Desktop registry files for the fact sources: a root working in a worktree that declared
 * pull request 66, its child in the main checkout that declared 67, and a session last active
 * twenty days ago that declared 99 in a third checkout, which the fourteen-day window leaves out.
 */
const writeClaudeDesktopWorkRegistry = (
  home: string,
  input: {
    readonly checkoutPath: string;
    readonly now: Date;
    readonly oldPath: string;
    readonly repository?: string;
    readonly worktreePath: string;
  },
): void => {
  const directory = path.join(home, '.config', 'Claude', 'claude-code-sessions', 'account-a', 'org-a');
  mkdirSync(directory, { recursive: true });
  const hour = 3_600_000;
  const pullRequest = (number: number) => ({
    autoFix: false,
    baseRef: 'main',
    branch: `feat/pr-${String(number)}`,
    host: 'github.com',
    own: true,
    prNumber: number,
    provider: 'github',
    repo: input.repository ?? 'fixture/project',
    state: 'OPEN',
    url: `https://github.com/${input.repository ?? 'fixture/project'}/pull/${String(number)}`,
  });
  const document = (spec: {
    readonly cwd: string;
    readonly hoursAgo: number;
    readonly id: string;
    readonly pullRequestNumber: number;
    readonly spawnedFrom?: string;
    readonly worktreePath?: string;
  }) => {
    const lastActivityAt = input.now.getTime() - spec.hoursAgo * hour;
    return {
      cliSessionId: `cli-${spec.id}`,
      createdAt: lastActivityAt - hour,
      cwd: spec.cwd,
      isArchived: false,
      lastActivityAt,
      postTurnSummary: {
        needs_action: '',
        status_category: 'completed',
        status_detail: 'Done.',
        summarizes_uuid: `uuid-${spec.id}`,
      },
      prs: [pullRequest(spec.pullRequestNumber)],
      sessionId: `local_${spec.id}`,
      title: `Fixture: ${spec.id}`,
      titleSource: 'auto',
      ...(spec.spawnedFrom === undefined
        ? {}
        : { spawnedFrom: { sessionId: spec.spawnedFrom, taskId: 'task_1', title: 'spawn' } }),
      ...(spec.worktreePath === undefined
        ? {}
        : { branch: 'feat/wt-1', worktreeName: path.basename(spec.worktreePath), worktreePath: spec.worktreePath }),
    };
  };
  const documents = [
    document({
      cwd: input.checkoutPath,
      hoursAgo: 1,
      id: 'desktop-work-root',
      pullRequestNumber: 66,
      worktreePath: input.worktreePath,
    }),
    document({
      cwd: input.checkoutPath,
      hoursAgo: 0.5,
      id: 'desktop-work-child',
      pullRequestNumber: 67,
      spawnedFrom: 'local_desktop-work-root',
    }),
    document({ cwd: input.oldPath, hoursAgo: 20 * 24, id: 'desktop-work-old', pullRequestNumber: 99 }),
  ];
  for (const entry of documents) {
    writeFileSync(path.join(directory, `${entry.sessionId}.json`), JSON.stringify(entry));
  }
};

/** A runner that answers the assumed `acli jira workitem view <KEY> --json` without spawning anything. */
const fakeJiraRunner =
  (calls: BoundedProcessOptions[]): BoundedProcessRunner =>
  (options) => {
    calls.push(options);
    if (options.command === 'acli' && options.args[2] === 'search') {
      return Effect.succeed({ durationMs: 1, exitCode: 0, stdout: '[]' });
    }
    if (options.command === 'acli' && options.args.slice(0, 3).join(' ') === 'jira workitem view') {
      return Effect.succeed({
        durationMs: 1,
        exitCode: 0,
        stdout: JSON.stringify({
          fields: {
            comment: {
              comments: [
                { author: { displayName: 'Sam' }, body: 'Reply.', created: '2026-10-21T20:00:00.000Z', id: '1' },
              ],
              total: 1,
            },
            status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
            summary: `Issue ${options.args[3] ?? ''}`,
            updated: '2026-10-21T20:00:00.000Z',
          },
          key: options.args[3],
        }),
      });
    }
    return Effect.succeed({ durationMs: 1, exitCode: 1, stdout: '' });
  };

/**
 * Three Desktop registry files for the Jira source: a root whose declared pull request branch and
 * own branch carry XYZ-2090 and whose written branches add XYZ-2091 and the XYZ-0 placeholder, its
 * more recent child writing XYZ-2091 again and XYZ-2092, and a session last active twenty days ago
 * on XYZ-1999, which the fourteen-day window leaves out. Titles carry a key that must never link.
 */
const writeClaudeDesktopJiraRegistry = (home: string, now: Date): void => {
  const directory = path.join(home, '.config', 'Claude', 'claude-code-sessions', 'account-a', 'org-a');
  mkdirSync(directory, { recursive: true });
  const hour = 3_600_000;
  const document = (spec: {
    readonly branch?: string;
    readonly hoursAgo: number;
    readonly id: string;
    readonly pullRequestBranch?: string;
    readonly spawnedFrom?: string;
    readonly writtenBranches?: readonly string[];
  }) => {
    const lastActivityAt = now.getTime() - spec.hoursAgo * hour;
    return {
      cliSessionId: `cli-${spec.id}`,
      createdAt: lastActivityAt - hour,
      cwd: path.join(home, 'projects', 'example'),
      isArchived: false,
      lastActivityAt,
      postTurnSummary: {
        needs_action: '',
        status_category: 'completed',
        status_detail: 'Done.',
        summarizes_uuid: `uuid-${spec.id}`,
      },
      prs:
        spec.pullRequestBranch === undefined
          ? []
          : [
              {
                autoFix: false,
                baseRef: 'main',
                branch: spec.pullRequestBranch,
                host: 'github.com',
                own: true,
                prNumber: 66,
                provider: 'github',
                repo: 'fixture/project',
                state: 'OPEN',
                url: 'https://github.com/fixture/project/pull/66',
              },
            ],
      sessionId: `local_${spec.id}`,
      title: `XYZ-7777 ${spec.id}`,
      titleSource: 'auto',
      ...(spec.branch === undefined ? {} : { branch: spec.branch }),
      ...(spec.writtenBranches === undefined ? {} : { writtenBranches: spec.writtenBranches }),
      ...(spec.spawnedFrom === undefined
        ? {}
        : { spawnedFrom: { sessionId: spec.spawnedFrom, taskId: 'task_1', title: 'spawn' } }),
    };
  };
  const documents = [
    document({
      branch: 'feat/XYZ-2090/collector',
      hoursAgo: 1,
      id: 'desktop-jira-root',
      pullRequestBranch: 'feat/XYZ-2090/collector',
      writtenBranches: ['fix/XYZ-2091/nav', 'chore/XYZ-0/agent-setup'],
    }),
    document({
      hoursAgo: 0.5,
      id: 'desktop-jira-child',
      spawnedFrom: 'local_desktop-jira-root',
      writtenBranches: ['XYZ-2091', 'hotfix/XYZ-2092/urgent'],
    }),
    document({ hoursAgo: 20 * 24, id: 'desktop-jira-old', writtenBranches: ['feat/XYZ-1999/old'] }),
  ];
  for (const entry of documents) {
    writeFileSync(path.join(directory, `${entry.sessionId}.json`), JSON.stringify(entry));
  }
};

describe('jira issue source', () => {
  test('registers Jira at a two-minute cadence and detects it by the acli executable', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-jira-detection-'));
    try {
      const absent = await createRegistry(home, { acliAvailable: () => false });
      expect(Duration.toMillis(absent.get('jira.issues')?.cadence ?? Duration.zero)).toBe(120_000);
      expect(await Effect.runPromise(absent.get('jira.issues')?.detect ?? Effect.die('missing'))).toEqual({
        availability: 'not-detected',
        reason: {
          code: 'input-missing',
          message: 'The Atlassian CLI (acli) was not found on PATH, so Jira issues cannot be observed.',
        },
      });
      expect(
        await Effect.runPromise(absent.get('jira.issues')?.run(progressContext([])) ?? Effect.die('missing')),
      ).toMatchObject({ unavailable: expect.anything() });
      const present = await createRegistry(home, { acliAvailable: () => true });
      expect((await Effect.runPromise(present.get('jira.issues')?.detect ?? Effect.die('missing'))).availability).toBe(
        'detected',
      );
      writeHomeConfig(home, { jira: { enabled: 'yes' } });
      const misconfigured = await createRegistry(home, { acliAvailable: () => true });
      expect(
        (await Effect.runPromise(misconfigured.get('jira.issues')?.detect ?? Effect.die('missing'))).availability,
      ).toBe('misconfigured');
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('observes the keys active Desktop sessions wrote in branch names, never titles, and records the run', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-jira-desktop-'));
    try {
      const now = new Date('2026-10-21T21:00:00.000Z');
      writeClaudeDesktopJiraRegistry(home, now);
      // The operator's workflow names "In Progress" as handed off; matching ignores case.
      writeHomeConfig(home, { jira: { handedOffStatuses: ['in progress'] } });
      const calls: BoundedProcessOptions[] = [];
      const registry = await createRegistry(home, {
        acliAvailable: () => true,
        now: () => now,
        workFactProcessRunner: fakeJiraRunner(calls),
      });
      expect(
        await Effect.runPromise(
          registry.get('claude.desktop-sessions')?.run(progressContext([])) ?? Effect.die('missing'),
        ),
      ).toMatchObject({ inputCount: 3, outputCount: 3 });
      const result = await Effect.runPromise(
        registry.get('jira.issues')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      expect(result).toEqual({ changed: false, inputCount: 3, outputCount: 3, warnings: [] });
      // Child (30 min ago) before root (1 h ago); each key once; the placeholder, the title's key
      // and the twenty-day-old session's key are never read.
      expect(calls.filter(({ args }) => args[2] === 'view').map(({ command, args }) => [command, ...args])).toEqual([
        [
          'acli',
          'jira',
          'workitem',
          'view',
          'XYZ-2091',
          '--fields',
          'key,summary,status,assignee,updated,parent,comment',
          '--json',
        ],
        [
          'acli',
          'jira',
          'workitem',
          'view',
          'XYZ-2092',
          '--fields',
          'key,summary,status,assignee,updated,parent,comment',
          '--json',
        ],
        [
          'acli',
          'jira',
          'workitem',
          'view',
          'XYZ-2090',
          '--fields',
          'key,summary,status,assignee,updated,parent,comment',
          '--json',
        ],
      ]);
      expect(calls.every(({ env }) => !Object.keys(env ?? {}).some((name) => SECRET_LIKE_VARIABLE.test(name)))).toBe(
        true,
      );
      const stored = await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath: usageStorePath(home) }));
      expect(stored.items.map(({ latest }) => latest.key).sort()).toEqual(['XYZ-2090', 'XYZ-2091', 'XYZ-2092']);
      expect(stored.items.every(({ latest }) => latest.outcome === 'observed' && latest.comments.length === 1)).toBe(
        true,
      );
      expect(stored.items.every(({ latest }) => latest.handedOff === true)).toBe(true);
      const serialized = JSON.stringify(stored);
      expect(serialized).not.toContain('XYZ-1999');
      expect(serialized).not.toContain('XYZ-7777');
      expect(serialized).not.toContain('XYZ-0"');
      const { runs } = await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }));
      expect(runs).toContainEqual({
        disabled: false,
        failed: 0,
        machineId: machine.id,
        message: null,
        outcomeCode: null,
        observed: 3,
        ranAt: canonicalInstantFromDate(now),
        sourceId: 'jira.issues',
      });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('records a disabled run without calling acli when jira.enabled is false', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-jira-disabled-'));
    try {
      writeHomeConfig(home, { jira: { enabled: false, site: 'example.atlassian.net' } });
      const calls: BoundedProcessOptions[] = [];
      const registry = await createRegistry(home, {
        acliAvailable: () => true,
        workFactProcessRunner: fakeJiraRunner(calls),
      });
      const result = await Effect.runPromise(
        registry.get('jira.issues')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      expect(result).toMatchObject({ unavailable: { code: 'policy-disabled' } });
      expect(calls).toEqual([]);
      const { runs } = await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }));
      expect(runs).toContainEqual(
        expect.objectContaining({
          disabled: true,
          message: 'jira.enabled is false in the local config.',
          sourceId: 'jira.issues',
        }),
      );
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('an acli that disappeared after detection records the run as disabled with the reason', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-jira-vanished-'));
    try {
      const now = new Date('2026-10-21T21:00:00.000Z');
      writeClaudeDesktopJiraRegistry(home, now);
      const calls: BoundedProcessOptions[] = [];
      const registry = await createRegistry(home, {
        acliAvailable: () => true,
        now: () => now,
        workFactProcessRunner: (options) => {
          calls.push(options);
          return Effect.fail(new BoundedProcessError({ kind: 'unavailable', message: 'Bounded process unavailable' }));
        },
      });
      await Effect.runPromise(
        registry.get('claude.desktop-sessions')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      const result = await Effect.runPromise(
        registry.get('jira.issues')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      expect(result).toEqual({
        changed: false,
        inputCount: 0,
        outputCount: 0,
        unavailable: { code: 'input-missing', message: 'acli not installed' },
        warnings: [],
      });
      expect(calls).toHaveLength(1);
      const stored = await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath: usageStorePath(home) }));
      expect(stored.items).toEqual([]);
      const { runs } = await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }));
      expect(runs).toContainEqual(
        expect.objectContaining({
          disabled: true,
          failed: 0,
          message: 'acli not installed',
          observed: 0,
          sourceId: 'jira.issues',
        }),
      );
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });
});

const discoveredPullRequest = (number: number, repository = 'fixture/project') => ({
  isDraft: false,
  number,
  repository: { nameWithOwner: repository },
  title: `Discovered ${String(number)}`,
  updatedAt: '2026-10-21T18:30:00Z',
  url: `https://github.com/${repository}/pull/${String(number)}`,
});

test('served declarations retain session identity through same-cycle attachment and repeated runs', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-declared-served-'));
  try {
    const now = new Date('2026-10-21T21:00:00.000Z');
    const timestamp = canonicalInstantFromDate(now);
    const rows: SerializedRow[] = ['declaring', 'unrelated', 'foreign'].map((id) => ({
      activeDate: timestamp,
      calls: 1,
      costActual: null,
      costApprox: 0,
      costKnown: true,
      date: timestamp,
      durationMs: 1,
      endDate: timestamp,
      freshTokens: 0,
      harness: 'Codex',
      lineDelta: null,
      linesAdded: null,
      linesDeleted: null,
      model: 'fixture',
      name: id,
      project: 'fixture',
      provider: 'fixture',
      sessionLabel: id,
      source: {
        harnessKey: 'codex',
        machineId: id === 'foreign' ? 'different-machine' : machine.id,
        machineLabel: machine.label,
        rootSourceSessionId: id,
        sourceSessionId: id,
        sourcePath: '/fixture/shared-checkout',
        vcs: {
          branches: [],
          headCommit: null,
          partial: false,
          repository: null,
          pullRequests:
            id === 'unrelated'
              ? []
              : [12, 13].map((number) => ({
                  number,
                  observedAt: timestamp,
                  repository: 'fixture/project',
                  url: `https://github.com/fixture/project/pull/${number}`,
                })),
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
      generatedAt: timestamp,
      machineFreshness: {
        kind: 'available',
        machines: [{ id: machine.id, label: machine.label, lastSeenAt: timestamp }],
        observedAt: timestamp,
        omittedMachines: 0,
        skippedRows: 0,
      },
      omittedRows: 0,
      timeZone: 'UTC',
    };
    const dbPath = usageStorePath(home);
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine }));
    await Effect.runPromise(
      publishServedReportRevision({
        dbPath,
        now: now.getTime(),
        ttlMs: 300_000,
        revision: 'declared-sessions',
        assemble: () => ({
          configFingerprint: 'c'.repeat(64),
          generatedAt: timestamp,
          projectAliases: [],
          projectGroupConfigs: [],
          rows,
          sourceAuthorities: rows.map(() => 'local-observed' as const),
          support,
        }),
      }),
    );
    const registry = await createRegistry(home, {
      ghAvailable: () => true,
      now: () => now,
      workFactProcessRunner: (options) =>
        options.args[0] === 'search'
          ? Effect.succeed({
              durationMs: 1,
              exitCode: 0,
              stdout: JSON.stringify([12, 13].map((number) => discoveredPullRequest(number))),
            })
          : fakeWorkFactRunner([])(options),
    });
    const source = registry.get('github.pull-requests')!;
    for (let repeat = 0; repeat < 2; repeat++) {
      await Effect.runPromise(source.run(progressContext([])));
      const page = await Effect.runPromise(
        queryWorkThreadsPage({ dbPath, query: { cursor: null, limit: 50, project: null, search: null, tab: 'open' } }),
      );
      expect(page.rows).toHaveLength(2);
      const links = await Effect.runPromise(
        queryWorkThreadLinks({ dbPath, threadIds: page.rows.map(({ thread }) => thread.threadId) }),
      );
      const sessions = links.filter(({ kind }) => kind === 'session');
      expect(sessions).toHaveLength(2);
      expect(
        sessions.every(
          ({ key, provenance }) => key === 'session:machine-a/codex/declaring' && provenance === 'declared',
        ),
      ).toBe(true);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Desktop PR declarations join same-cycle discovered threads once and respect detached session links', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-declared-desktop-'));
  try {
    const now = new Date('2026-10-21T21:00:00.000Z');
    const directory = path.join(home, '.config', 'Claude', 'claude-code-sessions', 'account-a', 'org-a');
    mkdirSync(directory, { recursive: true });
    for (const [id, numbers] of [
      ['declaring', [12, 13]],
      ['unrelated', []],
      ['observed-only', [12]],
      ['not-owned', [13]],
      ['unsupported', [12]],
    ] as const) {
      writeFileSync(
        path.join(directory, `local_${id}.json`),
        JSON.stringify({
          cliSessionId: id === 'unsupported' ? '/unsupported' : `cli-${id}`,
          sessionId: `local_${id}`,
          createdAt: now.getTime() - 7_200_000,
          lastActivityAt: now.getTime() - 3_600_000,
          cwd: '/fixture/shared-checkout',
          isArchived: false,
          title: id,
          titleSource: 'auto',
          prs: numbers.map((number) => ({
            autoFix: false,
            baseRef: 'main',
            branch: 'feature',
            host: 'github.com',
            own: id === 'observed-only' ? undefined : id !== 'not-owned',
            prNumber: number,
            provider: 'github',
            repo: 'fixture/project',
            state: 'OPEN',
            url: `https://github.com/fixture/project/pull/${number}`,
          })),
        }),
      );
    }
    const registry = await createRegistry(home, {
      ghAvailable: () => true,
      now: () => now,
      workFactProcessRunner: (options) =>
        options.args[0] === 'search'
          ? Effect.succeed({
              durationMs: 1,
              exitCode: 0,
              stdout: JSON.stringify([12, 13].map((number) => discoveredPullRequest(number))),
            })
          : fakeWorkFactRunner([])(options),
    });
    await Effect.runPromise(registry.get('claude.desktop-sessions')!.run(progressContext([])));
    const source = registry.get('github.pull-requests')!;
    const readLinks = async () => {
      const page = await Effect.runPromise(
        queryWorkThreadsPage({
          dbPath: usageStorePath(home),
          query: { cursor: null, limit: 50, project: null, search: null, tab: 'open' },
        }),
      );
      expect(page.rows).toHaveLength(2);
      return Effect.runPromise(
        queryWorkThreadLinks({
          dbPath: usageStorePath(home),
          threadIds: page.rows.map(({ thread }) => thread.threadId),
        }),
      );
    };
    for (let run = 0; run < 2; run++) {
      const result = await Effect.runPromise(source.run(progressContext([])));
      expect(result.warnings).toEqual([
        { code: 'declared-sessions-truncated', message: expect.stringContaining('could not be read') },
      ]);
      const links = await readLinks();
      expect(links.filter(({ kind }) => kind === 'session')).toHaveLength(2);
      expect(
        links
          .filter(({ kind }) => kind === 'session')
          .every(
            ({ key, provenance }) => key === 'session:machine-a/claude/cli-declaring' && provenance === 'declared',
          ),
      ).toBe(true);
    }
    const detached = (await readLinks()).find(({ kind }) => kind === 'session');
    if (!detached) {
      throw new Error('Expected declared link');
    }
    await Effect.runPromise(
      applyWorkThreadCommand({
        dbPath: usageStorePath(home),
        machineId: machine.id,
        now: now.toISOString(),
        command: { op: 'detach-link', commandId: randomUUID(), threadId: detached.threadId, linkId: detached.linkId },
      }),
    );
    await Effect.runPromise(source.run(progressContext([])));
    const links = await readLinks();
    expect(links.filter(({ kind, detachedAt }) => kind === 'session' && detachedAt === null)).toHaveLength(1);
    expect(links.find(({ linkId }) => linkId === detached.linkId)?.detachedAt).not.toBeNull();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a PR run that rebuilds the branch index warns with the count of Desktop rows the title read refused', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-branch-desktop-refused-'));
  try {
    // Eight accounts whose discovery fails carry enough warnings to fill the cap on their own.
    writeHomeConfig(home, {
      github: {
        accounts: [
          ...Array.from({ length: 8 }, (_, index) => ({
            ghUser: `fixture-user-${String(index)}`,
            host: 'github.com',
            owner: `fixture-owner-${String(index)}`,
          })),
          // A search that fills its limit is a bounded truncation warning.
          { ghUser: 'fixture-user-full', host: 'github.com', owner: 'fixture' },
        ],
      },
    });
    const now = new Date('2026-10-21T21:00:00.000Z');
    const timestamp = canonicalInstantFromDate(now);
    const directory = path.join(home, '.config', 'Claude', 'claude-code-sessions', 'account-a', 'org-a');
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      path.join(directory, 'local_refused.json'),
      JSON.stringify({
        cliSessionId: 'cli-refused',
        sessionId: 'local_refused',
        createdAt: now.getTime() - 7_200_000,
        lastActivityAt: now.getTime() - 3_600_000,
        cwd: '/fixture/checkout',
        isArchived: false,
        title: 'Fixture: refused title',
        titleSource: 'auto',
      }),
    );
    // A declaration from a session id the reader cannot use is a bounded declaration warning.
    writeFileSync(
      path.join(directory, 'local_unsupported.json'),
      JSON.stringify({
        cliSessionId: '/unsupported',
        sessionId: 'local_unsupported',
        createdAt: now.getTime() - 7_200_000,
        lastActivityAt: now.getTime() - 3_600_000,
        cwd: '/fixture/checkout',
        isArchived: false,
        title: 'Fixture: unsupported session',
        titleSource: 'auto',
        prs: [
          {
            autoFix: false,
            baseRef: 'main',
            branch: 'feature',
            host: 'github.com',
            own: true,
            prNumber: 12,
            provider: 'github',
            repo: 'fixture/project',
            state: 'OPEN',
            url: 'https://github.com/fixture/project/pull/12',
          },
        ],
      }),
    );
    // A proven declaration while the declarations are incomplete is a bounded identity warning.
    writeFileSync(
      path.join(directory, 'local_declaring.json'),
      JSON.stringify({
        cliSessionId: 'cli-declaring',
        sessionId: 'local_declaring',
        createdAt: now.getTime() - 7_200_000,
        lastActivityAt: now.getTime() - 3_600_000,
        cwd: '/fixture/checkout',
        isArchived: false,
        title: 'Fixture: declaring session',
        titleSource: 'auto',
        prs: [
          {
            autoFix: false,
            baseRef: 'main',
            branch: 'declared',
            host: 'github.com',
            own: true,
            prNumber: 13,
            provider: 'github',
            repo: 'fixture/project',
            state: 'OPEN',
            url: 'https://github.com/fixture/project/pull/13',
          },
        ],
      }),
    );
    const registry = await createRegistry(home, {
      ghAvailable: () => true,
      now: () => now,
      workFactProcessRunner: (options) => {
        if (options.args[0] === 'auth') {
          return Effect.succeed({ durationMs: 1, exitCode: 0, stdout: 'SYNTHETIC_ACCOUNT_TOKEN' });
        }
        if (options.args[0] === 'search' && options.args.includes('fixture')) {
          return Effect.succeed({
            durationMs: 1,
            exitCode: 0,
            stdout: JSON.stringify(Array.from({ length: 50 }, (_, index) => discoveredPullRequest(index + 100))),
          });
        }
        return options.args[0] === 'search'
          ? Effect.succeed({ durationMs: 1, exitCode: 1, stdout: '' })
          : fakeWorkFactRunner([])(options);
      },
    });
    await Effect.runPromise(registry.get('claude.desktop-sessions')!.run(progressContext([])));
    const dbPath = usageStorePath(home);
    const { Database } = await import('bun:sqlite');
    const writable = new Database(dbPath);
    try {
      writable
        .query('UPDATE claude_desktop_sessions SET prior_cli_session_ids_json = ? WHERE desktop_session_id = ?')
        .run('not json', 'local_refused');
    } finally {
      writable.close(true);
    }
    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine }));
    await Effect.runPromise(
      publishServedReportRevision({
        dbPath,
        now: now.getTime(),
        ttlMs: 300_000,
        revision: 'branch-desktop-refused',
        assemble: () => ({
          configFingerprint: 'c'.repeat(64),
          generatedAt: timestamp,
          projectAliases: [],
          projectGroupConfigs: [],
          rows: [],
          sourceAuthorities: [],
          support: {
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
              sessionCount: 0,
              tools: 0,
              totalCost: 0,
              turns: 0,
              unpricedCount: 0,
            },
            filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
            generatedAt: timestamp,
            machineFreshness: {
              kind: 'available',
              machines: [{ id: machine.id, label: machine.label, lastSeenAt: timestamp }],
              observedAt: timestamp,
              omittedMachines: 0,
              skippedRows: 0,
            },
            omittedRows: 0,
            timeZone: 'UTC',
          },
        }),
      }),
    );
    await createLinkedThread(home, [{ kind: 'session', key: `session:${machine.id}/claude/cli-declaring` }]);
    const source = registry.get('github.pull-requests')!;
    const rebuilt = await Effect.runPromise(source.run(progressContext([])));
    const discovery = rebuilt.warnings.filter(({ code }) => code.startsWith('pull-request-discovery-'));
    expect(discovery).toHaveLength(8);
    // The source-control snapshot and the logged codes keep only the first warnings of a run:
    // every bounded category, then discovery warnings in the slots left. The wait category is
    // not produced here; only the pullRequestRunWarnings tests below pin its place.
    const bounded = [
      'work-branches-desktop-titles-skipped',
      'declared-sessions-truncated',
      'work-thread-identity-uncertain',
      'pull-requests-truncated',
    ];
    const snapshot = sanitizeWarnings(rebuilt.warnings);
    const logged = sanitizeSourceWarningCodes(rebuilt.warnings);
    expect(snapshot).toContainEqual({
      code: 'work-branches-desktop-titles-skipped',
      message: 'Branch reconciliation left out 1 Claude Desktop rows the title read refused.',
    });
    for (const code of [...bounded, 'pull-request-discovery-network']) {
      expect(snapshot.map((warning) => warning.code)).toContain(code);
      expect(logged).toContain(code);
    }
    // The index is already built for this revision, so the next run reads no Desktop row.
    const repeated = await Effect.runPromise(source.run(progressContext([])));
    expect(repeated.warnings.map(({ code }) => code)).not.toContain('work-branches-desktop-titles-skipped');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

describe('pull-request run warnings under the source-control cap', () => {
  const warning = (code: string) => ({ code, message: `Fixture ${code}.` });
  const failingAccounts = (count: number) =>
    Array.from({ length: count }, () => warning('pull-request-discovery-invalid'));
  const keptCodes = (warnings: readonly { code: string; message: string }[]) => ({
    snapshot: sanitizeWarnings(warnings).map(({ code }) => code),
    logged: sanitizeSourceWarningCodes(warnings),
  });

  test('keep every bounded category when the reviewer sequence meets five failing accounts', () => {
    const warnings = pullRequestRunWarnings({
      branches: [warning('work-branches-desktop-titles-skipped')],
      declaration: [warning('declared-sessions-truncated')],
      desktop: [],
      discovery: failingAccounts(5),
      identity: [warning('work-thread-identity-uncertain')],
      truncation: null,
      wait: [warning('pull-request-wait-unproven')],
    });
    const bounded = [
      'work-branches-desktop-titles-skipped',
      'declared-sessions-truncated',
      'work-thread-identity-uncertain',
      'pull-request-wait-unproven',
    ];
    const { snapshot, logged } = keptCodes(warnings);
    for (const code of [...bounded, 'pull-request-discovery-invalid']) {
      expect(snapshot).toContain(code);
      expect(logged).toContain(code);
    }
    expect(snapshot.filter((code) => code === 'pull-request-discovery-invalid')).toHaveLength(4);
  });

  test('keep every bounded category at its largest and drop only discovery warnings', () => {
    const bounded = {
      branches: [warning('work-branches-truncated'), warning('work-branches-desktop-titles-skipped')],
      declaration: [warning('declared-sessions-truncated')],
      desktop: [warning('merged-links-unread')],
      identity: [warning('work-thread-identity-uncertain')],
      truncation: 'Observed 40 of 46 candidate pull requests; additional search results may be omitted.',
      wait: [warning('work-thread-waits-truncated'), warning('pull-request-wait-unproven')],
    };
    const boundedCodes = [
      'work-branches-truncated',
      'work-branches-desktop-titles-skipped',
      'declared-sessions-truncated',
      'merged-links-unread',
      'work-thread-identity-uncertain',
      'pull-requests-truncated',
      'work-thread-waits-truncated',
      'pull-request-wait-unproven',
    ];
    const { snapshot, logged } = keptCodes(pullRequestRunWarnings({ ...bounded, discovery: failingAccounts(8) }));
    expect(snapshot.toSorted()).toEqual(boundedCodes.toSorted());
    expect(logged).toEqual(boundedCodes.toSorted());
    // One bounded warning fewer leaves a slot, and a discovery warning takes it.
    const withSlot = keptCodes(pullRequestRunWarnings({ ...bounded, desktop: [], discovery: failingAccounts(8) }));
    expect(withSlot.snapshot).toContain('pull-request-discovery-invalid');
    expect(withSlot.logged).toContain('pull-request-discovery-invalid');
    for (const code of boundedCodes.filter((kept) => kept !== 'merged-links-unread')) {
      expect(withSlot.snapshot).toContain(code);
    }
  });
});

describe('discovered work fact sources', () => {
  test('discovers author and review requests without sessions, deduplicates, and preserves roles on repeated runs', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-discovered-prs-'));
    try {
      const calls: BoundedProcessOptions[] = [];
      const runner: BoundedProcessRunner = (options) => {
        if (options.args[0] === 'search') {
          calls.push(options);
          const numbers = options.args[2] === '--author=@me' ? [12] : [12, 13];
          return Effect.succeed({
            durationMs: 1,
            exitCode: 0,
            stdout: JSON.stringify(numbers.map((number) => discoveredPullRequest(number))),
          });
        }
        return fakeWorkFactRunner(calls)(options);
      };
      const registry = await createRegistry(home, { ghAvailable: () => true, workFactProcessRunner: runner });
      for (let repeat = 0; repeat < 2; repeat += 1) {
        expect(
          await Effect.runPromise(
            registry.get('github.pull-requests')?.run(progressContext([])) ?? Effect.die('missing'),
          ),
        ).toEqual({ changed: false, inputCount: 2, outputCount: 2, warnings: [] });
      }
      // Author, personal and team review searches on each of the two runs.
      expect(calls.filter(({ args }) => args[0] === 'search')).toHaveLength(6);
      const stored = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath: usageStorePath(home) }));
      expect(
        stored.items
          .map(({ latest }) => [latest.number, latest.discoveryRole])
          .sort(([a], [b]) => Number(a) - Number(b)),
      ).toEqual([
        [12, 'author'],
        [13, 'review-requested'],
      ]);
      // Repeated discovery seeds one thread per pull request, with no session behind it.
      const threads = await Effect.runPromise(
        queryWorkThreadsPage({
          dbPath: usageStorePath(home),
          query: { cursor: null, limit: 50, project: null, search: null, tab: 'open' },
        }),
      );
      expect(
        threads.rows
          .map(({ thread }) => [thread.originKey, thread.intent, thread.followState])
          .sort(([left], [right]) => String(left).localeCompare(String(right))),
      ).toEqual([
        ['github.com/fixture/project#12', 'change', 'following'],
        ['github.com/fixture/project#13', 'review', 'following'],
      ]);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('explicit links win priority and account while discovery supplies their role before truncation', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-discovery-priority-'));
    try {
      writeHomeConfig(home, {
        github: {
          accounts: [
            { ghUser: 'alice', host: 'github.com', owner: 'fixture' },
            { ghUser: 'alice', host: 'github.com', owner: 'other' },
            { ghUser: 'shadowed', host: 'github.com', owner: 'Fixture' },
          ],
        },
      });
      const calls: BoundedProcessOptions[] = [];
      const runner: BoundedProcessRunner = (options) => {
        if (options.args[0] === 'auth') {
          calls.push(options);
          return Effect.succeed({
            durationMs: 1,
            exitCode: 0,
            stdout: options.args.includes('--user') ? 'SYNTHETIC_ACCOUNT_TOKEN' : 'SYNTHETIC_ACTIVE_TOKEN',
          });
        }
        if (options.args[0] === 'search') {
          calls.push(options);
          const rows =
            options.args[2] === '--author=@me'
              ? Array.from({ length: 45 }, (_, index) => discoveredPullRequest(index + 1))
              : [];
          return Effect.succeed({ durationMs: 1, exitCode: 0, stdout: JSON.stringify(rows) });
        }
        return fakeWorkFactRunner(calls)(options);
      };
      const registry = await createRegistry(home, {
        ghAvailable: () => true,
        workFactProcessRunner: runner,
        workFactInputs: {
          linkedPullRequests: () =>
            Effect.succeed([
              { host: 'github.com', number: 45, repository: 'Fixture/project' },
              { host: 'github.com', number: 46, repository: 'unconfigured/project' },
            ]),
        },
      });
      const result = await Effect.runPromise(
        registry.get('github.pull-requests')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      expect(result).toMatchObject({
        inputCount: 40,
        outputCount: 40,
        warnings: [{ code: 'pull-requests-truncated', message: expect.stringContaining('46') }],
      });
      const searches = calls.filter(({ args }) => args[0] === 'search');
      expect(searches).toHaveLength(3);
      expect(calls.filter(({ args }) => args[0] === 'auth').map(({ args }) => args)).toEqual([
        ['auth', 'token', '--user', 'alice', '--hostname', 'github.com'],
        ['auth', 'token', '--user', 'alice', '--hostname', 'github.com'],
        ['auth', 'token', '--hostname', 'github.com'],
      ]);
      expect(searches[0]?.args).toEqual(expect.arrayContaining(['--owner', 'fixture', 'other']));
      const views = calls.filter(({ args }) => args[0] === 'pr');
      expect(views[0]?.args.slice(0, 5)).toEqual(['pr', 'view', '45', '--repo', 'Fixture/project']);
      expect(views.filter(({ args }) => args[2] === '45')).toHaveLength(1);
      expect(views.find(({ args }) => args[2] === '46')?.env?.GH_TOKEN).toBe('SYNTHETIC_ACTIVE_TOKEN');
      const stored = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath: usageStorePath(home) }));
      expect(stored.items.find(({ latest }) => latest.number === 45)?.latest).toMatchObject({
        accountLabel: 'alice',
        discoveryRole: 'author',
        repository: 'Fixture/project',
      });
      expect(stored.items.find(({ latest }) => latest.number === 46)?.latest.discoveryRole).toBeNull();
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('persists and reports discovery authentication failure even with no linked PRs', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-discovery-auth-'));
    try {
      const calls: BoundedProcessOptions[] = [];
      const registry = await createRegistry(home, {
        ghAvailable: () => true,
        workFactProcessRunner: (options) => {
          calls.push(options);
          return Effect.succeed({ durationMs: 1, exitCode: 4, stdout: '' });
        },
      });
      const result = await Effect.runPromise(
        registry.get('github.pull-requests')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      expect(result).toMatchObject({
        inputCount: 0,
        outputCount: 0,
        warnings: [{ code: 'pull-request-discovery-unauthenticated' }],
      });
      expect(calls.map(({ args }) => args)).toEqual([['auth', 'token', '--hostname', 'github.com']]);
      const { runs } = await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }));
      expect(runs).toContainEqual(
        expect.objectContaining({
          failed: 1,
          observed: 0,
          sourceId: 'github.pull-requests',
          outcomeCode: 'unauthenticated',
          message: expect.stringContaining('unauthenticated'),
        }),
      );
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('discovers and observes assigned Jira issues into the intake without creating tasks', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-discovery-jira-'));
    try {
      const calls: BoundedProcessOptions[] = [];
      const registry = await createRegistry(home, {
        acliAvailable: () => true,
        workFactProcessRunner: (options) => {
          if (options.args[2] === 'search') {
            calls.push(options);
            return Effect.succeed({
              durationMs: 1,
              exitCode: 0,
              stdout: JSON.stringify([{ key: 'DEMO-12' }, { key: 'DEMO-12' }]),
            });
          }
          return fakeJiraRunner(calls)(options);
        },
      });
      const result = await Effect.runPromise(
        registry.get('jira.issues')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      expect(result).toMatchObject({ changed: false, inputCount: 1, outputCount: 1, warnings: [] });
      expect(calls.map(({ args }) => args[2])).toEqual(['search', 'view']);
      const stored = await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath: usageStorePath(home) }));
      expect(stored.items.map(({ latest }) => [latest.key, latest.outcome])).toEqual([['DEMO-12', 'observed']]);
      const threads = await Effect.runPromise(
        queryWorkThreadsPage({
          dbPath: usageStorePath(home),
          query: { cursor: null, limit: 50, project: null, search: null, tab: 'open' },
        }),
      );
      expect(threads.rows).toEqual([]);
      const intake = await Effect.runPromise(
        queryJiraIntake({ dbPath: usageStorePath(home), limit: 50, machineId: machine.id }),
      );
      expect(intake.items.map(({ key }) => key)).toEqual(['jira:default/DEMO-12']);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('persists missing acli with zero linked issues both before and after detection', async () => {
    for (const available of [false, true]) {
      const home = mkdtempSync(path.join(tmpdir(), 'engine-discovery-jira-absent-'));
      try {
        const calls: BoundedProcessOptions[] = [];
        const registry = await createRegistry(home, {
          acliAvailable: () => available,
          workFactProcessRunner: (options) => {
            calls.push(options);
            return Effect.fail(
              new BoundedProcessError({ kind: 'unavailable', message: 'Bounded process unavailable' }),
            );
          },
        });
        const result = await Effect.runPromise(
          registry.get('jira.issues')?.run(progressContext([])) ?? Effect.die('missing'),
        );
        expect(result).toMatchObject({ inputCount: 0, outputCount: 0, unavailable: { code: 'input-missing' } });
        expect(calls).toHaveLength(available ? 1 : 0);
        const { runs } = await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }));
        expect(runs).toContainEqual(
          expect.objectContaining({
            disabled: true,
            observed: 0,
            message: 'acli not installed',
            sourceId: 'jira.issues',
          }),
        );
      } finally {
        rmSync(home, { force: true, recursive: true });
      }
    }
  });
});

test('Jira discovery keeps explicit keys first and reports the observation ceiling', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-jira-discovery-ceiling-'));
  try {
    const now = new Date('2026-10-21T21:00:00.000Z');
    writeClaudeDesktopJiraRegistry(home, now);
    const calls: BoundedProcessOptions[] = [];
    const registry = await createRegistry(home, {
      acliAvailable: () => true,
      now: () => now,
      workFactProcessRunner: (options) => {
        if (options.args[2] === 'search') {
          calls.push(options);
          return Effect.succeed({
            durationMs: 1,
            exitCode: 0,
            stdout: JSON.stringify([
              { key: 'XYZ-2091' },
              ...Array.from({ length: 25 }, (_, index) => ({ key: `DEMO-${String(index + 1)}` })),
            ]),
          });
        }
        return fakeJiraRunner(calls)(options);
      },
    });
    await Effect.runPromise(registry.get('claude.desktop-sessions')?.run(progressContext([])) ?? Effect.die('missing'));
    const result = await Effect.runPromise(
      registry.get('jira.issues')?.run(progressContext([])) ?? Effect.die('missing'),
    );
    expect(result).toMatchObject({
      inputCount: 20,
      outputCount: 20,
      warnings: [{ code: 'jira-sync-pending', message: expect.stringContaining('8') }],
    });
    const viewedKeys = calls.filter(({ args }) => args[2] === 'view').map(({ args }) => args[3]);
    expect(viewedKeys.slice(0, 4)).toEqual(['XYZ-2091', 'XYZ-2092', 'XYZ-2090', 'DEMO-1']);
    expect(viewedKeys.filter((key) => key === 'XYZ-2091')).toHaveLength(1);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test('a reset Jira checkpoint is stated, not counted as a failure, and keeps the quick continuation', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-jira-checkpoint-reset-'));
  try {
    let now = new Date('2026-10-21T21:00:00.000Z');
    const registry = await createRegistry(home, {
      acliAvailable: () => true,
      now: () => now,
      workFactProcessRunner: (options) =>
        options.args[2] === 'search'
          ? Effect.succeed({
              durationMs: 1,
              exitCode: 0,
              stdout: JSON.stringify(Array.from({ length: 25 }, (_, index) => ({ key: `DEMO-${String(index + 1)}` }))),
            })
          : fakeJiraRunner([])(options),
    });
    await Effect.runPromise(registry.get('jira.issues')?.run(progressContext([])) ?? Effect.die('missing'));
    const { Database } = await import('bun:sqlite');
    const db = new Database(usageStorePath(home));
    db.query("UPDATE jira_sync_state SET state_json = '{'").run();
    db.close();
    now = new Date('2026-10-21T21:00:01.000Z');

    // The reset runs a full check: more tickets than one pass reads, every read observed.
    const result = await Effect.runPromise(
      registry.get('jira.issues')?.run(progressContext([])) ?? Effect.die('missing'),
    );

    expect(result).toMatchObject({
      continueSoon: true,
      warnings: expect.arrayContaining([expect.objectContaining({ code: 'jira-checkpoint-reset' })]),
    });
    const { runs } = await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }));
    expect(runs.find((run) => run.sourceId === 'jira.issues')).toMatchObject({
      failed: 0,
      message: expect.stringContaining('checkpoint could not be read'),
      observed: 20,
    });
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test('Jira candidates past the ceiling rotate in on the next run, never-read keys first', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-jira-rotation-'));
  try {
    let now = new Date('2026-10-21T21:00:00.000Z');
    writeClaudeDesktopJiraRegistry(home, now);
    const calls: BoundedProcessOptions[] = [];
    const registry = await createRegistry(home, {
      acliAvailable: () => true,
      now: () => now,
      workFactProcessRunner: (options) =>
        options.args[2] === 'search'
          ? Effect.succeed({
              durationMs: 1,
              exitCode: 0,
              stdout: JSON.stringify(Array.from({ length: 25 }, (_, index) => ({ key: `DEMO-${String(index + 1)}` }))),
            })
          : fakeJiraRunner(calls)(options),
    });
    await Effect.runPromise(registry.get('claude.desktop-sessions')?.run(progressContext([])) ?? Effect.die('missing'));
    await Effect.runPromise(registry.get('jira.issues')?.run(progressContext([])) ?? Effect.die('missing'));
    const first = calls.splice(0).map(({ args }) => args[3]);
    expect(first).toHaveLength(20);
    now = new Date('2026-10-21T21:00:01.000Z');
    await Effect.runPromise(registry.get('jira.issues')?.run(progressContext([])) ?? Effect.die('missing'));
    const second = calls.map(({ args }) => args[3]);
    const unread = Array.from({ length: 8 }, (_, index) => `DEMO-${String(index + 18)}`);
    // The next run drains the durable backlog without re-reading unchanged tickets.
    expect(new Set(second.slice(0, 8))).toEqual(new Set(unread));
    expect(second).toHaveLength(8);
    expect(new Set([...first, ...second]).size).toBe(28);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test('Jira discovery authentication failure remains visible while explicit issues are observed', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-jira-discovery-failure-'));
  try {
    const now = new Date('2026-10-21T21:00:00.000Z');
    writeClaudeDesktopJiraRegistry(home, now);
    const registry = await createRegistry(home, {
      acliAvailable: () => true,
      now: () => now,
      workFactProcessRunner: (options) =>
        options.args[2] === 'search'
          ? Effect.succeed({ durationMs: 1, exitCode: 1, stdout: JSON.stringify({ status: 401 }) })
          : fakeJiraRunner([])(options),
    });
    await Effect.runPromise(registry.get('claude.desktop-sessions')?.run(progressContext([])) ?? Effect.die('missing'));
    const result = await Effect.runPromise(
      registry.get('jira.issues')?.run(progressContext([])) ?? Effect.die('missing'),
    );
    expect(result).toMatchObject({
      inputCount: 3,
      outputCount: 3,
      warnings: [{ code: 'jira-discovery-unauthenticated' }],
    });
    const { runs } = await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }));
    expect(runs).toContainEqual(
      expect.objectContaining({
        failed: 1,
        observed: 3,
        sourceId: 'jira.issues',
        outcomeCode: 'unauthenticated',
        message: expect.stringContaining('unauthenticated'),
      }),
    );
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test('successive discovery and explicit casing variants preserve source spelling and explicit priority', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-pr-canonical-identity-'));
  try {
    let cycle = 0;
    const calls: BoundedProcessOptions[] = [];
    const registry = await createRegistry(home, {
      ghAvailable: () => true,
      now: () => new Date(Date.UTC(2026, 9, 21, 21, cycle)),
      workFactInputs: {
        linkedPullRequests: () =>
          Effect.succeed(cycle === 0 ? [] : [{ host: 'github.com', repository: 'fixture/project', number: 12 }]),
      },
      workFactProcessRunner: (options) => {
        if (options.args[0] === 'search') {
          calls.push(options);
          return Effect.succeed({
            durationMs: 1,
            exitCode: 0,
            stdout: JSON.stringify(
              options.args[2] === '--author=@me' ? [discoveredPullRequest(12, 'Fixture/Project')] : [],
            ),
          });
        }
        return fakeWorkFactRunner(calls)(options);
      },
    });
    for (cycle = 0; cycle < 2; cycle += 1) {
      expect(
        await Effect.runPromise(
          registry.get('github.pull-requests')?.run(progressContext([])) ?? Effect.die('missing'),
        ),
      ).toEqual({ changed: false, inputCount: 1, outputCount: 1, warnings: [] });
      const repository = cycle === 0 ? 'Fixture/Project' : 'fixture/project';
      const stored = await Effect.runPromise(
        queryLatestPullRequestObservations({
          dbPath: usageStorePath(home),
          links: [{ host: 'github.com', number: 12, repository }],
        }),
      );
      expect(stored.items).toHaveLength(1);
      expect(stored.items[0]?.latest).toMatchObject({
        host: 'github.com',
        repository,
        number: 12,
        discoveryRole: 'author',
        outcome: 'observed',
      });
    }
    expect(calls.filter(({ args }) => args[0] === 'pr').map(({ args }) => args[4])).toEqual([
      'Fixture/Project',
      'fixture/project',
    ]);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

const createLinkedThread = async (
  home: string,
  links: readonly WorkThreadLinkInput[],
  options: { readonly done?: boolean; readonly machineId?: string; readonly now?: string } = {},
) => {
  const dbPath = usageStorePath(home);
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  const result = await Effect.runPromise(
    applyWorkThreadCommand({
      dbPath,
      machineId: options.machineId ?? machine.id,
      now: options.now ?? '2026-10-21T20:00:00.000Z',
      command: {
        op: 'create',
        commandId: randomUUID(),
        title: 'Operator thread',
        projectLabel: null,
        objective: null,
        intent: null,
        links,
      },
    }),
  );
  if (!result.ok) {
    throw new Error('Thread fixture creation failed');
  }
  if (options.done) {
    const closed = await Effect.runPromise(
      applyWorkThreadCommand({
        dbPath,
        machineId: options.machineId ?? machine.id,
        now: '2026-10-21T20:30:00.000Z',
        command: {
          op: 'set-follow-state',
          commandId: randomUUID(),
          threadId: result.threadId,
          expectedRevision: result.followRevision,
          to: 'done',
          reason: 'Fixture closed',
          acknowledgedRemainders: [],
          waitingFor: null,
          waitingOn: null,
        },
      }),
    );
    if (!closed.ok) {
      throw new Error('Thread fixture closure failed');
    }
  }
  return result;
};

test('an open thread PR remains observable after discovery drops it until a merged fact is stored', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-thread-merged-'));
  try {
    await createLinkedThread(home, [{ kind: 'pull-request', key: 'github.com/Fixture/Project#70' }]);
    await createLinkedThread(home, [{ kind: 'pull-request', key: 'github.com/fixture/project#71' }], { done: true });
    await createLinkedThread(home, [{ kind: 'pull-request', key: 'github.com/fixture/project#72' }], {
      machineId: 'other-machine',
    });
    const calls: BoundedProcessOptions[] = [];
    let cycle = 0;
    const registry = await createRegistry(home, {
      ghAvailable: () => true,
      now: () => new Date(Date.parse('2026-10-21T21:00:00.000Z') + cycle * 1000),
      workFactProcessRunner: (options) => {
        if (options.args[0] === 'search') {
          calls.push(options);
          return Effect.succeed({
            durationMs: 1,
            exitCode: 0,
            stdout: JSON.stringify(cycle === 0 ? [discoveredPullRequest(70)] : []),
          });
        }
        if (options.args[0] === 'pr') {
          calls.push(options);
          return Effect.succeed({
            durationMs: 1,
            exitCode: 0,
            stdout: JSON.stringify({
              ...JSON.parse(pullRequestView(options.args[4] ?? '', Number(options.args[2]))),
              state: cycle === 0 ? 'OPEN' : 'MERGED',
              mergedAt: cycle === 0 ? null : '2026-10-21T21:00:01Z',
            }),
          });
        }
        return fakeWorkFactRunner(calls)(options);
      },
    });
    for (cycle = 0; cycle < 3; cycle += 1) {
      const result = await Effect.runPromise(registry.get('github.pull-requests')!.run(progressContext([])));
      expect(result).toMatchObject({
        inputCount: cycle < 2 ? 1 : 0,
        outputCount: cycle < 2 ? 1 : 0,
        warnings: [],
      });
    }
    expect(calls.filter(({ args }) => args[0] === 'pr').map(({ args }) => args[2])).toEqual(['70', '70']);
    const stored = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath: usageStorePath(home) }));
    expect(stored.items[0]?.latest.state).toBe('MERGED');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('observes an older linked PR when newer merged links fill the candidate bound', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-thread-pr-eligibility-'));
  try {
    await createLinkedThread(home, [{ kind: 'pull-request', key: 'github.com/fixture/project#1' }]);
    await createLinkedThread(
      home,
      Array.from({ length: 40 }, (_, index) => ({
        kind: 'pull-request' as const,
        key: `github.com/fixture/project#${index + 2}`,
      })),
      { now: '2026-10-21T20:00:01.000Z' },
    );
    await Effect.runPromise(
      importPullRequestObservations({
        dbPath: usageStorePath(home),
        observations: Array.from({ length: 40 }, (_, index) => ({
          accountLabel: null,
          baseRef: 'main',
          checksRollup: 'success' as const,
          draft: false,
          headRef: 'fixture',
          history: { complete: true, items: [] },
          host: 'github.com',
          machineId: machine.id,
          mergedAt: '2026-10-21T20:00:02.000Z',
          number: index + 2,
          observedAt: '2026-10-21T20:00:03.000Z',
          outcome: 'observed' as const,
          outcomeMessage: null,
          repository: 'Fixture/Project',
          reviewDecision: null,
          state: 'MERGED' as const,
          title: 'Merged fixture',
          updatedAt: '2026-10-21T20:00:02.000Z',
          url: `https://github.com/Fixture/Project/pull/${index + 2}`,
        })),
      }),
    );
    const calls: BoundedProcessOptions[] = [];
    const registry = await createRegistry(home, {
      ghAvailable: () => true,
      workFactProcessRunner: (options) =>
        options.args[0] === 'search'
          ? Effect.succeed({ durationMs: 1, exitCode: 0, stdout: '[]' })
          : fakeWorkFactRunner(calls)(options),
    });
    for (let cycle = 0; cycle < 2; cycle++) {
      expect(await Effect.runPromise(registry.get('github.pull-requests')!.run(progressContext([])))).toMatchObject({
        inputCount: 1,
        outputCount: 1,
        warnings: [],
      });
    }
    expect(calls.filter(({ args }) => args[0] === 'pr').map(({ args }) => args[2])).toEqual(['1', '1']);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test('re-reads a merged PR stored without its status history once, then leaves it alone', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-thread-pr-history-backfill-'));
  try {
    await createLinkedThread(home, [{ kind: 'pull-request', key: 'github.com/fixture/project#80' }]);
    await Effect.runPromise(
      importPullRequestObservations({
        dbPath: usageStorePath(home),
        observations: [
          {
            accountLabel: null,
            baseRef: 'main',
            checksRollup: 'success' as const,
            draft: false,
            headRef: 'fixture',
            host: 'github.com',
            machineId: machine.id,
            mergedAt: '2026-10-21T20:00:02.000Z',
            number: 80,
            observedAt: '2026-10-21T20:00:03.000Z',
            outcome: 'observed' as const,
            outcomeMessage: null,
            repository: 'Fixture/Project',
            reviewDecision: 'APPROVED',
            state: 'MERGED' as const,
            title: 'Merged before histories were read',
            updatedAt: '2026-10-21T20:00:02.000Z',
            url: 'https://github.com/Fixture/Project/pull/80',
          },
        ],
      }),
    );
    const calls: BoundedProcessOptions[] = [];
    const registry = await createRegistry(home, {
      ghAvailable: () => true,
      workFactProcessRunner: (options) => {
        if (options.args[0] === 'search') {
          return Effect.succeed({ durationMs: 1, exitCode: 0, stdout: '[]' });
        }
        if (options.args[0] === 'pr') {
          calls.push(options);
          return Effect.succeed({
            durationMs: 1,
            exitCode: 0,
            stdout: JSON.stringify({
              ...JSON.parse(pullRequestView(options.args[4] ?? '', Number(options.args[2]))),
              state: 'MERGED',
              mergedAt: '2026-10-21T20:00:02Z',
            }),
          });
        }
        return fakeWorkFactRunner(calls)(options);
      },
    });
    for (let cycle = 0; cycle < 2; cycle++) {
      await Effect.runPromise(registry.get('github.pull-requests')!.run(progressContext([])));
    }
    expect(calls.filter(({ args }) => args[0] === 'pr').map(({ args }) => args[2])).toEqual(['80']);
    const stored = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath: usageStorePath(home) }));
    expect(stored.items[0]?.latest.history).toEqual({
      complete: true,
      items: [{ actor: 'reviewer', at: parseCanonicalInstant('2026-10-20T09:00:00.000Z'), kind: 'approved' }],
    });
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test('observes an older default-site Jira link when other sites fill the candidate bound', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-thread-jira-eligibility-'));
  try {
    await createLinkedThread(home, [{ kind: 'jira-issue', key: 'jira:default/LINKED-1' }]);
    await createLinkedThread(
      home,
      Array.from({ length: 20 }, (_, index) => ({
        kind: 'jira-issue' as const,
        key: `jira:other-site/OTHER-${index + 1}`,
      })),
      { now: '2026-10-21T20:00:01.000Z' },
    );
    const calls: BoundedProcessOptions[] = [];
    const registry = await createRegistry(home, {
      acliAvailable: () => true,
      workFactProcessRunner: (options) =>
        options.args[2] === 'search'
          ? Effect.succeed({ durationMs: 1, exitCode: 0, stdout: '[]' })
          : fakeJiraRunner(calls)(options),
    });
    for (let cycle = 0; cycle < 2; cycle++) {
      expect(await Effect.runPromise(registry.get('jira.issues')!.run(progressContext([])))).toMatchObject({
        inputCount: cycle === 0 ? 1 : 0,
        outputCount: cycle === 0 ? 1 : 0,
        warnings: [],
      });
    }
    expect(calls.filter(({ args }) => args[2] === 'view').map(({ args }) => args[3])).toEqual(['LINKED-1']);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

const writeCrowdedDesktopRegistry = (home: string, now: Date): void => {
  const directory = path.join(home, '.config', 'Claude', 'claude-code-sessions', 'account-a', 'org-a');
  mkdirSync(directory, { recursive: true });
  for (let number = 1; number <= 45; number += 1) {
    const sessionId = `local_crowded-${number}`;
    writeFileSync(
      path.join(directory, `${sessionId}.json`),
      JSON.stringify({
        cliSessionId: `cli-crowded-${number}`,
        createdAt: now.getTime() - 7_200_000,
        cwd: path.join(home, 'projects', 'example'),
        isArchived: false,
        lastActivityAt: now.getTime() - 3_600_000,
        branch: `feat/SESSION-${number}`,
        prs: [
          {
            autoFix: false,
            baseRef: 'main',
            branch: `feat/SESSION-${number}`,
            host: 'github.com',
            own: true,
            prNumber: number,
            provider: 'github',
            repo: 'fixture/project',
            state: 'OPEN',
            url: `https://github.com/fixture/project/pull/${number}`,
          },
        ],
        sessionId,
        title: `Crowded session ${number}`,
        titleSource: 'auto',
      }),
    );
  }
};

test('declared session attachment bounds remain visible in warnings and persisted run messages', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-declared-session-bound-'));
  try {
    const now = new Date('2026-10-21T21:00:00.000Z');
    writeClaudeDesktopWorkRegistry(home, {
      checkoutPath: path.join(home, 'checkout'),
      worktreePath: path.join(home, 'worktree'),
      oldPath: path.join(home, 'old'),
      now,
    });
    const { threadId } = await createLinkedThread(home, [
      { kind: 'pull-request', key: 'github.com/fixture/project#66' },
      ...Array.from({ length: 63 }, (_, index) => ({
        kind: 'session' as const,
        key: `session:machine-a/codex/existing-${index}`,
      })),
    ]);
    const registry = await createRegistry(home, {
      ghAvailable: () => true,
      now: () => now,
      workFactProcessRunner: fakeWorkFactRunner([]),
    });
    await Effect.runPromise(registry.get('claude.desktop-sessions')!.run(progressContext([])));
    const result = await Effect.runPromise(registry.get('github.pull-requests')!.run(progressContext([])));
    expect(result.warnings).toEqual([
      { code: 'declared-sessions-truncated', message: expect.stringContaining('attachment limits') },
    ]);
    const links = await Effect.runPromise(
      queryWorkThreadLinks({ dbPath: usageStorePath(home), threadIds: [threadId] }),
    );
    expect(links).toHaveLength(64);
    const { runs } = await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }));
    expect(runs.find(({ sourceId }) => sourceId === 'github.pull-requests')?.message).toContain('attachment limits');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('thread PRs precede 45 session-declared PRs and preserve truncation reporting', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-thread-crowded-prs-'));
  try {
    const now = new Date('2026-10-21T21:00:00.000Z');
    writeCrowdedDesktopRegistry(home, now);
    await createLinkedThread(home, [{ kind: 'pull-request', key: 'github.com/fixture/project#100' }]);
    const calls: BoundedProcessOptions[] = [];
    const registry = await createRegistry(home, {
      ghAvailable: () => true,
      now: () => now,
      workFactProcessRunner: fakeWorkFactRunner(calls),
    });
    expect(await Effect.runPromise(registry.get('claude.desktop-sessions')!.run(progressContext([])))).toMatchObject({
      inputCount: 45,
      outputCount: 45,
    });
    const result = await Effect.runPromise(registry.get('github.pull-requests')!.run(progressContext([])));
    expect(result).toMatchObject({
      inputCount: 40,
      outputCount: 40,
      warnings: [{ code: 'pull-requests-truncated', message: expect.stringContaining('46') }],
    });
    const viewed = calls.filter(({ args }) => args[0] === 'pr').map(({ args }) => Number(args[2]));
    expect(viewed[0]).toBe(100);
    const stored = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath: usageStorePath(home) }));
    expect(stored.items.find(({ latest }) => latest.number === 100)?.latest.outcome).toBe('observed');
    const runs = await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }));
    expect(runs.runs.find(({ sourceId }) => sourceId === 'github.pull-requests')?.message).toContain('40 of 46');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('thread Jira keys precede 45 session-declared keys and preserve truncation reporting', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-thread-crowded-jira-'));
  try {
    const now = new Date('2026-10-21T21:00:00.000Z');
    writeCrowdedDesktopRegistry(home, now);
    await createLinkedThread(home, [{ kind: 'jira-issue', key: 'jira:default/LINKED-1' }]);
    const calls: BoundedProcessOptions[] = [];
    const registry = await createRegistry(home, {
      acliAvailable: () => true,
      now: () => now,
      workFactProcessRunner: fakeJiraRunner(calls),
    });
    expect(await Effect.runPromise(registry.get('claude.desktop-sessions')!.run(progressContext([])))).toMatchObject({
      inputCount: 45,
      outputCount: 45,
    });
    const result = await Effect.runPromise(registry.get('jira.issues')!.run(progressContext([])));
    expect(result).toMatchObject({
      inputCount: 20,
      outputCount: 20,
      warnings: [{ code: 'jira-sync-pending', message: expect.stringContaining('26') }],
    });
    const viewed = calls.filter(({ args }) => args[2] === 'view').map(({ args }) => args[3]);
    expect(viewed[0]).toBe('LINKED-1');
    const stored = await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath: usageStorePath(home) }));
    expect(stored.items.find(({ latest }) => latest.key === 'LINKED-1')?.latest.outcome).toBe('observed');
    const runs = await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }));
    expect(runs.runs.find(({ sourceId }) => sourceId === 'jira.issues')?.message).toContain(
      '26 Jira tickets awaiting details',
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('thread PRs precede injected session links and bounded discovery results', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-thread-pr-priority-'));
  try {
    await createLinkedThread(
      home,
      Array.from({ length: 41 }, (_, i) => ({
        kind: 'pull-request' as const,
        key: `github.com/fixture/project#${String(i + 100)}`,
      })),
    );
    const calls: BoundedProcessOptions[] = [];
    const registry = await createRegistry(home, {
      ghAvailable: () => true,
      workFactInputs: {
        linkedPullRequests: () => Effect.succeed([{ host: 'github.com', repository: 'fixture/project', number: 5 }]),
      },
      workFactProcessRunner: (options) => {
        if (options.args[0] === 'search') {
          calls.push(options);
          return Effect.succeed({ durationMs: 1, exitCode: 0, stdout: JSON.stringify([discoveredPullRequest(1)]) });
        }
        return fakeWorkFactRunner(calls)(options);
      },
    });
    const result = await Effect.runPromise(registry.get('github.pull-requests')!.run(progressContext([])));
    expect(result).toMatchObject({ inputCount: 40, outputCount: 40, warnings: [{ code: 'pull-requests-truncated' }] });
    const viewed = calls.filter(({ args }) => args[0] === 'pr').map(({ args }) => Number(args[2]));
    expect(viewed.every((number) => number >= 100)).toBe(true);
    expect(viewed).not.toContain(5);
    expect(viewed).not.toContain(1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('thread Jira keys precede discovery and exclude Done, detached and other-site links', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-thread-jira-priority-'));
  try {
    await createLinkedThread(home, [{ kind: 'jira-issue', key: 'jira:default/LINKED-1' }]);
    await createLinkedThread(home, [{ kind: 'jira-issue', key: 'jira:default/CLOSED-1' }], { done: true });
    await createLinkedThread(home, [{ kind: 'jira-issue', key: 'jira:another-site/OTHER-1' }]);
    const detached = await createLinkedThread(home, [{ kind: 'jira-issue', key: 'jira:default/DETACHED-1' }]);
    const detail = await Effect.runPromise(
      queryWorkThreadLinks({ dbPath: usageStorePath(home), threadIds: [detached.threadId] }),
    );
    const detachedLink = detail[0];
    if (!detachedLink) {
      throw new Error('Missing fixture link');
    }
    const detach = await Effect.runPromise(
      applyWorkThreadCommand({
        dbPath: usageStorePath(home),
        machineId: machine.id,
        now: '2026-10-21T20:30:00.000Z',
        command: {
          op: 'detach-link',
          commandId: randomUUID(),
          threadId: detached.threadId,
          linkId: detachedLink.linkId,
        },
      }),
    );
    expect(detach.ok).toBe(true);
    const calls: BoundedProcessOptions[] = [];
    const registry = await createRegistry(home, {
      acliAvailable: () => true,
      workFactProcessRunner: (options) => {
        if (options.args[2] === 'search') {
          calls.push(options);
          return Effect.succeed({
            durationMs: 1,
            exitCode: 0,
            stdout: JSON.stringify(Array.from({ length: 25 }, (_, i) => ({ key: `DEMO-${String(i + 1)}` }))),
          });
        }
        return fakeJiraRunner(calls)(options);
      },
    });
    const result = await Effect.runPromise(registry.get('jira.issues')!.run(progressContext([])));
    expect(result).toMatchObject({ inputCount: 20, outputCount: 20, warnings: [{ code: 'jira-sync-pending' }] });
    const viewed = calls.filter(({ args }) => args[2] === 'view').map(({ args }) => args[3]);
    expect(viewed[0]).toBe('LINKED-1');
    expect(viewed).not.toContain('CLOSED-1');
    expect(viewed).not.toContain('DETACHED-1');
    expect(viewed).not.toContain('OTHER-1');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Jira incremental poll updates a done followed ticket absent from assignment discovery', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-jira-incremental-'));
  try {
    await createLinkedThread(home, [
      { kind: 'jira-issue', key: 'jira:default/LINKED-1' },
      { kind: 'jira-issue', key: 'jira:default/LINKED-2' },
    ]);
    let now = new Date('2026-10-28T10:00:00.000Z');
    let changed = false;
    const viewed: string[] = [];
    const registry = await createRegistry(home, {
      acliAvailable: () => true,
      now: () => now,
      workFactProcessRunner: (options) => {
        if (options.args[2] === 'search') {
          const incremental = options.args[4]?.startsWith('key IN');
          return Effect.succeed({
            durationMs: 1,
            exitCode: 0,
            stdout: incremental && changed ? '[{"key":"LINKED-1"}]' : '[]',
          });
        }
        const key = options.args[3]!;
        viewed.push(key);
        return Effect.succeed({
          durationMs: 1,
          exitCode: 0,
          stdout: JSON.stringify({
            key,
            fields: {
              summary: key,
              status: { name: changed ? 'Done' : 'To Do', statusCategory: { key: changed ? 'done' : 'new' } },
              updated: now.toISOString(),
            },
          }),
        });
      },
    });
    await Effect.runPromise(registry.get('jira.issues')!.run(progressContext([])));
    expect(new Set(viewed.splice(0))).toEqual(new Set(['LINKED-1', 'LINKED-2']));
    now = new Date('2026-10-28T10:02:00.000Z');
    changed = true;
    expect(await Effect.runPromise(registry.get('jira.issues')!.run(progressContext([])))).toMatchObject({
      inputCount: 1,
      outputCount: 1,
      warnings: [],
    });
    expect(viewed.splice(0)).toEqual(['LINKED-1']);
    const stored = await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath: usageStorePath(home) }));
    expect(stored.items.find((item) => item.latest.key === 'LINKED-1')?.latest.status).toBe('Done');
    expect(String(stored.items.find((item) => item.latest.key === 'LINKED-2')?.latest.observedAt)).toBe(
      '2026-10-28T10:00:00.000Z',
    );
    now = new Date('2026-10-28T10:04:00.000Z');
    changed = false;
    expect(await Effect.runPromise(registry.get('jira.issues')!.run(progressContext([])))).toMatchObject({
      inputCount: 0,
      outputCount: 0,
      warnings: [],
    });
    expect(viewed).toEqual([]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('one unreadable Jira issue retains its retry while healthy remaining batches continue', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'engine-jira-partial-catchup-'));
  try {
    const now = new Date('2026-10-28T10:00:00.000Z');
    writeClaudeDesktopJiraRegistry(home, now);
    const calls: BoundedProcessOptions[] = [];
    const registry = await createRegistry(home, {
      acliAvailable: () => true,
      now: () => now,
      workFactProcessRunner: (options) => {
        if (options.args[2] === 'search') {
          return Effect.succeed({
            durationMs: 1,
            exitCode: 0,
            stdout: JSON.stringify(Array.from({ length: 25 }, (_, i) => ({ key: `DEMO-${i + 1}` }))),
          });
        }
        if (options.args[3] === 'XYZ-2091') {
          return Effect.succeed({ durationMs: 1, exitCode: 1, stdout: 'unreadable' });
        }
        return fakeJiraRunner(calls)(options);
      },
    });
    await Effect.runPromise(registry.get('claude.desktop-sessions')!.run(progressContext([])));
    expect(await Effect.runPromise(registry.get('jira.issues')!.run(progressContext([])))).toMatchObject({
      continueSoon: true,
      inputCount: 20,
    });
    calls.length = 0;
    const next = await Effect.runPromise(registry.get('jira.issues')!.run(progressContext([])));
    expect(next.inputCount).toBe(9);
    expect(next.continueSoon).not.toBe(true);
    expect(calls.filter((call) => call.args[2] === 'view')).toHaveLength(8);
    expect(next.warnings).toContainEqual({ code: 'jira-sync-pending', message: '1 Jira ticket awaiting details.' });
    expect(next.warnings).toContainEqual({
      code: 'jira-details-incomplete',
      message: 'Jira detail reads failed: 1.',
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test.each([
  ['not-found', 1, '{"status":404}', []],
  ['invalid', 0, 'unreadable', ['LINKED-1']],
  ['network', 1, '{"status":503}', ['LINKED-1']],
  ['unauthenticated', 1, '{"status":401}', ['LINKED-1']],
] as const)(
  'Jira detail acknowledgement handles %s without losing retryable work',
  async (_, exitCode, stdout, pendingKeys) => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-jira-ack-'));
    try {
      await createLinkedThread(home, [{ kind: 'jira-issue', key: 'jira:default/LINKED-1' }]);
      const registry = await createRegistry(home, {
        acliAvailable: () => true,
        now: () => new Date('2026-10-28T10:00:00.000Z'),
        workFactProcessRunner: (options) =>
          Effect.succeed({
            durationMs: 1,
            exitCode: options.args[2] === 'search' ? 0 : exitCode,
            stdout: options.args[2] === 'search' ? '[]' : stdout,
          }),
      });
      const result = await Effect.runPromise(registry.get('jira.issues')!.run(progressContext([])));
      expect(
        await Effect.runPromise(queryJiraSyncState({ dbPath: usageStorePath(home), machineId: machine.id })),
      ).toMatchObject({ kind: 'present', state: { pendingKeys } });
      if (pendingKeys.length === 0) {
        expect(result.warnings).toEqual([]);
        expect(
          (await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath: usageStorePath(home) }))).items[0]?.latest
            .outcome,
        ).toBe('not-found');
      } else {
        expect(result.warnings).toContainEqual({
          code: 'jira-sync-pending',
          message: '1 Jira ticket awaiting details.',
        });
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

describe('collector-declared row retirement', () => {
  const openCodeRow = (sourceSessionId: string) => ({
    ...normalizeUsageRow({
      calls: 1,
      cost: actualCost(null),
      date: new Date('2026-07-16T09:00:00.000Z'),
      durationMs: 60_000,
      endDate: new Date('2026-07-16T09:01:00.000Z'),
      harness: 'OpenCode',
      model: 'claude-sonnet-4-6',
      name: `Session ${sourceSessionId}`,
      project: 'fixture',
      provider: 'Anthropic',
      tokens: { in: 10, out: 5, cr: 0, cw: 0 },
    }),
    source: { harnessKey: 'opencode', sourceSessionId },
  });
  const sessionIds = async (dbPath: string, statuses?: ('active' | 'deleted')[]) =>
    (
      await Effect.runPromise(
        queryReportRows({ dbPath, originMachineIds: [machine.id], ...(statuses ? { statuses } : {}) }),
      )
    ).rows
      .map((row) => row.source.sourceSessionId)
      .sort();

  test('retires declared sessions after the import, reports it, lets an emitted row win a conflict, and reactivates on re-emission', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-source-retirement-'));
    try {
      const dbPath = usageStorePath(home);
      // The adapter stands in for a collector that reclassifies one of its sessions between passes.
      let collection: {
        retiredSourceSessionIds?: readonly string[];
        rows: ReturnType<typeof openCodeRow>[];
        warnings: never[];
      } = { rows: [openCodeRow('usage-1'), openCodeRow('reclassified')], warnings: [] };
      const adapter: HarnessAdapter = {
        collectResult: Effect.sync(() => collection),
        metadata: HARNESS_METADATA.opencode,
      };
      const source = createSessionSource({
        adapter: () => Effect.succeed(adapter),
        dbPath,
        detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
        id: 'opencode.sessions',
        machine,
        now: () => new Date('2026-07-16T10:00:00.000Z'),
        storage: createLocalHistoryStorage(home),
      });

      const first = await Effect.runPromise(source.run(progressContext([])));
      const afterFirst = await sessionIds(dbPath);

      // Second pass: `reclassified` is positively observed but no longer a usage row of this
      // harness; `usage-1` is (defectively) both emitted and retired; `never-stored` has no row.
      collection = {
        retiredSourceSessionIds: ['reclassified', 'usage-1', 'never-stored'],
        rows: [openCodeRow('usage-1')],
        warnings: [],
      };
      const progress: unknown[] = [];
      const second = await Effect.runPromise(source.run(progressContext(progress)));
      const afterSecond = { active: await sessionIds(dbPath), deleted: await sessionIds(dbPath, ['deleted']) };
      // Third pass, same declaration: idempotent, nothing changes.
      const third = await Effect.runPromise(source.run(progressContext([])));

      // Fourth pass: the collector emits `reclassified` as a usage row again.
      collection = { rows: [openCodeRow('usage-1'), openCodeRow('reclassified')], warnings: [] };
      const fourth = await Effect.runPromise(source.run(progressContext([])));
      const afterFourth = { active: await sessionIds(dbPath), deleted: await sessionIds(dbPath, ['deleted']) };

      expect(first).toMatchObject({ changed: true, inputCount: 2, outputCount: 2, warnings: [] });
      expect(afterFirst).toEqual(['reclassified', 'usage-1']);
      expect(second).toMatchObject({
        changed: true,
        inputCount: 1,
        outputCount: 1,
        warnings: [{ code: 'rowRetirement.emittedAndRetired' }],
      });
      expect(progress).toEqual([
        { phase: 'reading' },
        { completed: 1, phase: 'normalizing', total: 1 },
        { completed: 0, phase: 'importing', total: 1 },
        {
          completed: 1,
          message: 'Retired 1 session the collector no longer counts as OpenCode sessions.',
          phase: 'importing',
          total: 1,
        },
      ]);
      expect(afterSecond).toEqual({ active: ['usage-1'], deleted: ['reclassified'] });
      expect(third).toMatchObject({ changed: false, warnings: [{ code: 'rowRetirement.emittedAndRetired' }] });
      expect(fourth).toMatchObject({ changed: true, inputCount: 2, outputCount: 2, warnings: [] });
      expect(afterFourth).toEqual({ active: ['reclassified', 'usage-1'], deleted: [] });
      expect(JSON.stringify([first, second, third, fourth])).not.toContain(home);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });
});

describe('session source perf spans', () => {
  const row = (sourceSessionId: string) => ({
    ...normalizeUsageRow({
      calls: 1,
      cost: actualCost(null),
      date: new Date('2026-07-16T09:00:00.000Z'),
      durationMs: 60_000,
      endDate: new Date('2026-07-16T09:01:00.000Z'),
      harness: 'OpenCode',
      model: 'claude-sonnet-4-6',
      name: `Session ${sourceSessionId}`,
      project: 'fixture',
      provider: 'Anthropic',
      tokens: { in: 10, out: 5, cr: 0, cw: 0 },
    }),
    source: { harnessKey: 'opencode', sourceSessionId },
  });
  const runSource = async (home: string) => {
    const rows = [row('one'), row('two')];
    const adapter: HarnessAdapter = {
      collectResult: Effect.sync(() => ({ rows, warnings: [] })),
      metadata: HARNESS_METADATA.opencode,
    };
    const source = createSessionSource({
      adapter: () => Effect.succeed(adapter),
      dbPath: usageStorePath(home),
      detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
      id: 'opencode.sessions',
      machine,
      now: () => new Date('2026-07-16T10:00:00.000Z'),
      storage: createLocalHistoryStorage(home),
    });
    const lines: string[] = [];
    const capture: Console.Console = {
      ...globalThis.console,
      error: (...values: unknown[]) => {
        lines.push(values.map(String).join(' '));
      },
    };
    const result = await Effect.runPromise(
      source.run(progressContext([])).pipe(Effect.provideService(Console.Console, capture)),
    );
    return { lines: lines.filter((line) => line.startsWith('[perf] ')), result };
  };
  let previousPerfFlag: string | undefined;

  beforeEach(() => {
    previousPerfFlag = process.env.AI_USAGE_PERF;
  });

  afterEach(() => {
    if (previousPerfFlag === undefined) {
      delete process.env.AI_USAGE_PERF;
    } else {
      process.env.AI_USAGE_PERF = previousPerfFlag;
    }
  });

  test('reports collection, import and retirement with row counts and memory figures when enabled', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-source-perf-'));
    try {
      process.env.AI_USAGE_PERF = '1';
      const { lines, result } = await runSource(home);

      expect(result).toMatchObject({ changed: true, inputCount: 2, outputCount: 2 });
      const byLabel = new Map(lines.map((line) => [line.split(' ')[1] ?? '', line]));
      expect([...byLabel.keys()]).toEqual([
        'aiUsage.engine.opencode.sessions.collect',
        'aiUsage.engine.opencode.sessions.importLocalRows',
        'aiUsage.engine.opencode.sessions.retireLocalRows',
      ]);
      expect(byLabel.get('aiUsage.engine.opencode.sessions.collect')).toContain(' rows=2');
      const imported = byLabel.get('aiUsage.engine.opencode.sessions.importLocalRows') ?? '';
      expect(imported).toContain(' inserted=2');
      expect(imported).toContain(' rows=2');
      for (const field of [
        'cpuMs=',
        'durationMs=',
        'heapUsedMbAfter=',
        'heapUsedMbBefore=',
        'rssMbAfter=',
        'rssMbBefore=',
      ]) {
        expect(imported).toContain(` ${field}`);
      }
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('reports nothing and returns the same result when disabled', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-source-perf-'));
    try {
      delete process.env.AI_USAGE_PERF;
      const { lines, result } = await runSource(home);

      expect(lines).toEqual([]);
      expect(result).toMatchObject({ changed: true, inputCount: 2, outputCount: 2 });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });
});

describe('source run branches (plan 127 characterization)', () => {
  test('fails a Codex session pass whose request observations the store rejects', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-codex-work-rejected-'));
    try {
      // The store parses each observation and counts the one it cannot read as rejected.
      const malformed = { sessionId: 'not-a-work-observation' } as unknown as CodexWorkObservation;
      const adapter: HarnessAdapter = {
        collectResult: Effect.succeed({ rows: [], warnings: [], workObservations: [malformed] }),
        metadata: HARNESS_METADATA.codex,
      };
      const source = createSessionSource({
        adapter: () => Effect.succeed(adapter),
        dbPath: usageStorePath(home),
        detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
        id: 'codex.sessions',
        machine,
        now: () => new Date('2026-07-16T10:00:00.000Z'),
        storage: createLocalHistoryStorage(home),
      });
      const progress: unknown[] = [];
      const exit = await Effect.runPromiseExit(source.run(progressContext(progress)));

      expect(Exit.isFailure(exit)).toBe(true);
      const failure = Exit.isFailure(exit) ? exit.cause.reasons.find((reason) => reason._tag === 'Fail') : undefined;
      expect(failure?._tag === 'Fail' ? failure.error : undefined).toMatchObject({
        _tag: 'SourceRunError',
        cause: new Error('Codex request import rejected 1 observations'),
        message: 'The source failed while reading or persisting local data.',
        sourceId: 'codex.sessions',
      });
      expect(progress).toEqual([
        { phase: 'reading' },
        { completed: 0, phase: 'normalizing', total: 0 },
        { completed: 0, phase: 'importing', total: 0 },
      ]);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('a Codex pass that only changes work observations wakes no publication', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-codex-work-only-'));
    try {
      const dbPath = usageStorePath(home);
      // The Codex work store never advances a generation, so these observations are not report inputs.
      const observation = (lastEventAt: string): CodexWorkObservation => ({
        forkedFromId: null,
        format: 'codex-work-v1',
        lastEventAt: parseCanonicalInstant(lastEventAt),
        latestUserMessageAt: null,
        omittedRequests: 0,
        originator: null,
        rejectedRecords: 0,
        requests: [],
        source: null,
        sourceSessionId: 'work-only-session',
        threadSource: null,
      });
      let collected = observation('2026-07-16T09:00:00.000Z');
      const adapter: HarnessAdapter = {
        collectResult: Effect.suspend(() => Effect.succeed({ rows: [], warnings: [], workObservations: [collected] })),
        metadata: HARNESS_METADATA.codex,
      };
      const source = createSessionSource({
        adapter: () => Effect.succeed(adapter),
        dbPath,
        detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
        id: 'codex.sessions',
        machine,
        now: () => new Date('2026-07-16T10:00:00.000Z'),
        storage: createLocalHistoryStorage(home),
      });
      await Effect.runPromise(source.run(progressContext([])));
      const before = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));

      collected = observation('2026-07-16T09:30:00.000Z');
      const second = await Effect.runPromise(source.run(progressContext([])));

      expect(second).toMatchObject({ changed: false, servedProjectionChanged: false });
      expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual(before);
      const stored = await Effect.runPromise(
        queryCodexWorkObservations({ dbPath, machineId: machine.id, sourceSessionIds: ['work-only-session'] }),
      );
      expect(stored.observations.map(({ lastEventAt }) => lastEventAt)).toEqual([
        parseCanonicalInstant('2026-07-16T09:30:00.000Z'),
      ]);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('a Codex pass that failed after its rows committed has their change reported by the next pass', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-codex-failed-after-rows-'));
    try {
      const dbPath = usageStorePath(home);
      const row = {
        ...normalizeUsageRow({
          calls: 1,
          cost: actualCost(null),
          date: new Date('2026-07-16T09:00:00.000Z'),
          durationMs: 60_000,
          endDate: new Date('2026-07-16T09:01:00.000Z'),
          harness: 'Codex',
          model: 'gpt-5',
          name: 'Session committed-then-failed',
          project: 'fixture',
          provider: 'OpenAI',
          tokens: { cr: 0, cw: 0, in: 10, out: 5 },
        }),
        source: { harnessKey: 'codex', sourceSessionId: 'committed-then-failed' },
      };
      // The store reads this observation as rejected and fails the pass after the row import committed.
      const malformed = { sessionId: 'not-a-work-observation' } as unknown as CodexWorkObservation;
      let workObservations: CodexWorkObservation[] = [malformed];
      const adapter: HarnessAdapter = {
        collectResult: Effect.suspend(() => Effect.succeed({ rows: [row], warnings: [], workObservations })),
        metadata: HARNESS_METADATA.codex,
      };
      const source = createSessionSource({
        adapter: () => Effect.succeed(adapter),
        dbPath,
        detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
        id: 'codex.sessions',
        machine,
        now: () => new Date('2026-07-16T10:00:00.000Z'),
        storage: createLocalHistoryStorage(home),
      });

      const failed = await Effect.runPromiseExit(source.run(progressContext([])));
      expect(Exit.isFailure(failed)).toBe(true);
      expect((await Effect.runPromise(queryReportRows({ dbPath }))).rows).toHaveLength(1);
      const committed = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));
      expect(committed.usageStoreGeneration).toBeGreaterThan(0);

      workObservations = [];
      const resumed = await Effect.runPromise(source.run(progressContext([])));

      // The rerun writes no row, but the advance the failed pass committed still needs its publication.
      expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual(committed);
      expect(resumed).toMatchObject({ changed: true, servedProjectionChanged: true });
      const settled = await Effect.runPromise(source.run(progressContext([])));
      expect(settled).toMatchObject({ changed: false, servedProjectionChanged: false });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('an RTK pass whose contribution lands only on an inactive row wakes no publication', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-rtk-inactive-'));
    try {
      const dbPath = usageStorePath(home);
      writeClaudeSession(home);
      const rtkPath = path.join(home, '.local', 'share', 'rtk', 'history.db');
      mkdirSync(path.dirname(rtkPath), { recursive: true });
      const { Database } = await import('bun:sqlite');
      const history = new Database(rtkPath);
      history.exec(
        'CREATE TABLE commands (timestamp TEXT, project_path TEXT, input_tokens INTEGER, output_tokens INTEGER, saved_tokens INTEGER)',
      );
      history
        .query('INSERT INTO commands VALUES (?, ?, ?, ?, ?)')
        .run('2026-07-16T10:00:30.000Z', '/work/project', 4, 2, 9);
      history.close();
      // The RTK pass lists the active rows, then reads its history. Flipping the row's status as the
      // history opens, below the store and without a generation advance, is the only way to make the
      // contribution land on a row the report does not show: the store's own retirement is a report
      // change of its own.
      const storage = createLocalHistoryStorage(home);
      let deactivateOnHistoryRead = false;
      const deactivating: typeof storage = {
        ...storage,
        openDatabase: (filePath) =>
          Effect.suspend(() => {
            if (deactivateOnHistoryRead && filePath === rtkPath) {
              const store = new Database(dbPath);
              try {
                store.exec("UPDATE usage_rows SET status = 'deleted'");
              } finally {
                store.close();
              }
            }
            return storage.openDatabase(filePath);
          }),
      };
      const registry = await Effect.runPromise(
        createScheduledSourceRegistry({ ...isolatedSourceOptions, machine }).pipe(
          Effect.provideService(LocalHistoryStorage, deactivating),
        ),
      );
      await Effect.runPromise(registry.get('claude.sessions')?.run(progressContext([])) ?? Effect.die('missing'));
      const before = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));

      deactivateOnHistoryRead = true;
      const result = await Effect.runPromise(
        registry.get('rtk.savings')?.run(progressContext([])) ?? Effect.die('missing'),
      );

      expect(result).toMatchObject({ changed: false, inputCount: 1, outputCount: 1 });
      expect(result).not.toHaveProperty('servedProjectionChanged');
      expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual(before);
      const store = new Database(dbPath, { readonly: true });
      try {
        expect(store.query('SELECT COUNT(*) AS count FROM usage_row_enrichments').get()).toEqual({ count: 1 });
      } finally {
        store.close();
      }
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('a run that finds the store gone after it existed fails', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-store-gone-'));
    try {
      const dbPath = usageStorePath(home);
      writeClaudeSession(home);
      let removeStore = false;
      const source = createSessionSource({
        adapter: () => Effect.succeed(HARNESS_ADAPTERS.claude),
        dbPath,
        // An unavailable run writes nothing after detection, so the store stays gone to the end.
        detect: Effect.sync((): SourceDetectionResult => {
          if (!removeStore) {
            return { availability: 'detected', reason: { code: 'none' } };
          }
          removeStoreFiles(dbPath);
          return { availability: 'not-detected', reason: { code: 'input-missing', message: 'Gone.' } };
        }),
        id: 'claude.sessions',
        machine,
        now: () => new Date('2026-07-16T10:00:00.000Z'),
        storage: createLocalHistoryStorage(home),
      });
      await Effect.runPromise(source.run(progressContext([])));

      removeStore = true;
      const exit = await Effect.runPromiseExit(source.run(progressContext([])));

      const failure = Exit.isFailure(exit) ? exit.cause.reasons.find((reason) => reason._tag === 'Fail') : undefined;
      expect(failure?._tag === 'Fail' ? failure.error : exit).toMatchObject({
        _tag: 'SourceRunError',
        cause: expect.objectContaining({ reason: 'store-missing' }),
        sourceId: 'claude.sessions',
      });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('a run whose store cannot tell its generations fails', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-store-generations-unread-'));
    try {
      const dbPath = usageStorePath(home);
      writeClaudeSession(home);
      await Effect.runPromise(initializeUsageStore({ dbPath }));
      const { Database } = await import('bun:sqlite');
      const writable = new Database(dbPath);
      try {
        writable.exec("DELETE FROM usage_store_metadata WHERE key = 'generation'");
      } finally {
        writable.close();
      }
      const source = createSessionSource({
        adapter: () => Effect.succeed(HARNESS_ADAPTERS.claude),
        dbPath,
        detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } } satisfies SourceDetectionResult),
        id: 'claude.sessions',
        machine,
        now: () => new Date('2026-07-16T10:00:00.000Z'),
        storage: createLocalHistoryStorage(home),
      });

      const exit = await Effect.runPromiseExit(source.run(progressContext([])));

      // Only a store that does not exist yet reads as zero generations; any other read failure fails the run.
      const failure = Exit.isFailure(exit) ? exit.cause.reasons.find((reason) => reason._tag === 'Fail') : undefined;
      expect(failure?._tag === 'Fail' ? failure.error : exit).toMatchObject({
        _tag: 'SourceRunError',
        cause: expect.objectContaining({ operation: 'queryUsageStoreGenerations', reason: 'storage-failure' }),
        sourceId: 'claude.sessions',
      });
      const store = new Database(dbPath, { readonly: true });
      try {
        expect(store.query('SELECT COUNT(*) AS count FROM usage_rows').get()).toEqual({ count: 0 });
      } finally {
        store.close();
      }
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('a run whose detection no longer finds the input answers unavailable without collecting', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-run-unavailable-'));
    try {
      writeClaudeSession(home);
      let adapterCalls = 0;
      // The detection writes into the progress list, so the order of the phase and the detection shows.
      const progress: unknown[] = [];
      const source = createSessionSource({
        adapter: () =>
          Effect.sync(() => {
            adapterCalls += 1;
            return HARNESS_ADAPTERS.claude;
          }),
        dbPath: usageStorePath(home),
        detect: Effect.sync(() => {
          progress.push('detect');
          return {
            availability: 'not-detected',
            reason: { code: 'input-missing', message: 'Gone.' },
          } satisfies SourceDetectionResult;
        }),
        id: 'claude.sessions',
        machine,
        now: () => new Date('2026-07-16T10:00:00.000Z'),
        storage: createLocalHistoryStorage(home),
      });

      const result = await Effect.runPromise(source.run(progressContext(progress)));

      expect(result).toEqual({
        changed: false,
        inputCount: 0,
        outputCount: 0,
        servedProjectionChanged: false,
        unavailable: { code: 'run-unavailable', message: 'The supported local input is no longer available.' },
        warnings: [],
      });
      expect(adapterCalls).toBe(0);
      expect(progress).toEqual([{ phase: 'reading' }, 'detect']);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('a Codex pass whose detection no longer finds the input still marks the last collection incomplete', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-codex-unavailable-start-'));
    try {
      const dbPath = usageStorePath(home);
      const observation: CodexWorkObservation = {
        forkedFromId: null,
        format: 'codex-work-v1',
        lastEventAt: parseCanonicalInstant('2026-07-16T09:00:00.000Z'),
        latestUserMessageAt: null,
        omittedRequests: 0,
        originator: null,
        rejectedRecords: 0,
        requests: [],
        source: null,
        sourceSessionId: 'unavailable-start-session',
        threadSource: null,
      };
      const adapter: HarnessAdapter = {
        collectResult: Effect.succeed({ rows: [], warnings: [], workObservations: [observation] }),
        metadata: HARNESS_METADATA.codex,
      };
      let availability: SourceDetectionResult = { availability: 'detected', reason: { code: 'none' } };
      const source = createSessionSource({
        adapter: () => Effect.succeed(adapter),
        dbPath,
        detect: Effect.sync(() => availability),
        id: 'codex.sessions',
        machine,
        now: () => new Date('2026-07-16T10:00:00.000Z'),
        storage: createLocalHistoryStorage(home),
      });
      const coverage = async () =>
        (
          await Effect.runPromise(
            queryCodexWorkObservations({
              dbPath,
              machineId: machine.id,
              sourceSessionIds: [observation.sourceSessionId],
            }),
          )
        ).incompleteSessionIds;
      await Effect.runPromise(source.run(progressContext([])));
      expect(await coverage()).toEqual([]);

      availability = { availability: 'not-detected', reason: { code: 'input-missing', message: 'Gone.' } };
      const progress: unknown[] = [];
      const result = await Effect.runPromise(source.run(progressContext(progress)));

      expect(result.unavailable?.code).toBe('run-unavailable');
      expect(progress).toEqual([{ phase: 'reading' }]);
      // The pass opened a new collection before its detection, so the older complete one no longer reads as current.
      expect(await coverage()).toEqual([observation.sourceSessionId]);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('a Claude Desktop run whose registry is gone still records its sweep as truncated', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-desktop-unavailable-sweep-'));
    try {
      writeClaudeDesktopRegistry(home);
      let now = new Date('2026-10-20T12:00:00.000Z');
      const registry = await createRegistry(home, { codexLiveAvailable: () => false, now: () => now });
      const source = registry.get('claude.desktop-sessions');
      const { Database } = await import('bun:sqlite');
      // The store exports no read of the sweep record to this package; read its row directly.
      const sweep = () => {
        const db = new Database(usageStorePath(home), { readonly: true });
        try {
          return db
            .query(
              'SELECT machine_id, collected_at, files_seen, files_parsed, truncated FROM claude_desktop_collection_state',
            )
            .all();
        } finally {
          db.close();
        }
      };
      await Effect.runPromise(source?.run(progressContext([])) ?? Effect.die('missing source'));
      expect(sweep()).toMatchObject([{ truncated: 0 }]);

      rmSync(path.join(home, '.config', 'Claude'), { force: true, recursive: true });
      now = new Date('2026-10-20T12:05:00.000Z');
      const progress: unknown[] = [];
      const result = await Effect.runPromise(source?.run(progressContext(progress)) ?? Effect.die('missing source'));

      expect(result.unavailable?.code).toBe('run-unavailable');
      expect(progress).toEqual([{ phase: 'reading' }]);
      expect(sweep()).toEqual([
        { collected_at: now.toISOString(), files_parsed: 0, files_seen: 0, machine_id: machine.id, truncated: 1 },
      ]);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('a Jira run whose detection no longer finds acli records a disabled run and names the reason', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-jira-unavailable-'));
    try {
      const calls: BoundedProcessOptions[] = [];
      const registry = await createRegistry(home, {
        acliAvailable: () => false,
        workFactProcessRunner: fakeJiraRunner(calls),
      });
      const source = registry.get('jira.issues');
      const detection = await Effect.runPromise(source?.detect ?? Effect.die('missing source'));
      const progress: unknown[] = [];

      const result = await Effect.runPromise(source?.run(progressContext(progress)) ?? Effect.die('missing source'));

      expect(detection.availability).toBe('not-detected');
      expect(result).toEqual({
        changed: false,
        inputCount: 0,
        outputCount: 0,
        unavailable: detection.reason,
        warnings: [],
      });
      expect(calls).toEqual([]);
      expect(progress).toEqual([{ phase: 'discovering' }]);
      const { runs } = await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }));
      expect(runs).toEqual([
        expect.objectContaining({ disabled: true, message: 'acli not installed', sourceId: 'jira.issues' }),
      ]);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('a Work fact run whose detection answers misconfigured fails as a config failure, collects nothing and records no run', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-work-fact-misconfigured-'));
    try {
      const dbPath = usageStorePath(home);
      await Effect.runPromise(initializeUsageStore({ dbPath }));
      writeHomeConfig(home, { github: { enabled: 'yes' }, jira: { enabled: 'yes' } });
      const calls: BoundedProcessOptions[] = [];
      const registry = await createRegistry(home, {
        acliAvailable: () => true,
        ghAvailable: () => true,
        workFactProcessRunner: fakeJiraRunner(calls),
      });
      for (const id of ['jira.issues', 'github.pull-requests'] as const) {
        const source = registry.get(id);
        const detection = await Effect.runPromise(source?.detect ?? Effect.die('missing source'));
        const progress: unknown[] = [];

        const exit = await Effect.runPromiseExit(
          source?.run(progressContext(progress)) ?? Effect.die('missing source'),
        );

        expect(detection.availability).toBe('misconfigured');
        const failure = Exit.isFailure(exit) ? exit.cause.reasons.find((reason) => reason._tag === 'Fail') : undefined;
        expect(failure?._tag === 'Fail' ? failure.error : exit).toMatchObject({
          _tag: 'SourceRunError',
          kind: 'config-invalid',
          sourceId: id,
        });
        expect(progress).toEqual([{ phase: 'discovering' }]);
      }
      expect(calls).toEqual([]);
      expect((await Effect.runPromise(queryWorkFactRunStates({ dbPath }))).runs).toEqual([]);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('a run whose store was replaced by a fresh one reports a change', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-store-replaced-'));
    try {
      const dbPath = usageStorePath(home);
      writeClaudeSession(home);
      let replaceStore = false;
      const source = createSessionSource({
        adapter: () => Effect.succeed(HARNESS_ADAPTERS.claude),
        dbPath,
        detect: Effect.gen(function* () {
          if (replaceStore) {
            replaceStore = false;
            removeStoreFiles(dbPath);
            yield* Effect.orDie(initializeUsageStore({ dbPath }));
          }
          return { availability: 'detected', reason: { code: 'none' } } satisfies SourceDetectionResult;
        }),
        id: 'claude.sessions',
        machine,
        now: () => new Date('2026-07-16T10:00:00.000Z'),
        storage: createLocalHistoryStorage(home),
      });
      await Effect.runPromise(source.run(progressContext([])));
      writeClaudeSession(home, 11);
      await Effect.runPromise(source.run(progressContext([])));
      const first = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));

      replaceStore = true;
      const replaced = await Effect.runPromise(source.run(progressContext([])));

      // The fresh store's generation is below the one the run read first: still a change to publish.
      const fresh = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));
      expect(fresh.usageStoreGeneration).toBeLessThan(first.usageStoreGeneration);
      expect(replaced).toMatchObject({ changed: true });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('a pull request source whose gh vanished before the run reports it unavailable without running gh', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-pr-vanished-'));
    try {
      const calls: BoundedProcessOptions[] = [];
      let ghPresent = true;
      const registry = await createRegistry(home, {
        ghAvailable: () => ghPresent,
        workFactProcessRunner: (options) => {
          calls.push(options);
          return Effect.succeed({ durationMs: 1, exitCode: 0, stdout: '[]' });
        },
      });
      ghPresent = false;
      const progress: unknown[] = [];
      const result = await Effect.runPromise(
        registry.get('github.pull-requests')?.run(progressContext(progress)) ?? Effect.die('missing'),
      );

      expect(result).toEqual({
        changed: false,
        inputCount: 0,
        outputCount: 0,
        unavailable: { code: 'run-unavailable', message: 'The supported local input is no longer available.' },
        warnings: [],
      });
      expect(progress).toEqual([{ phase: 'discovering' }]);
      expect(calls).toEqual([]);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('a Jira pass whose every detail read found no acli records the run as disabled', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-jira-detail-vanished-'));
    try {
      const now = new Date('2026-10-21T21:00:00.000Z');
      writeClaudeDesktopJiraRegistry(home, now);
      const calls: BoundedProcessOptions[] = [];
      const registry = await createRegistry(home, {
        acliAvailable: () => true,
        now: () => now,
        workFactProcessRunner: (options) => {
          calls.push(options);
          if (options.command === 'acli' && options.args[2] === 'search') {
            return Effect.succeed({ durationMs: 1, exitCode: 0, stdout: '[]' });
          }
          return Effect.fail(new BoundedProcessError({ kind: 'unavailable', message: 'Bounded process unavailable' }));
        },
      });
      await Effect.runPromise(
        registry.get('claude.desktop-sessions')?.run(progressContext([])) ?? Effect.die('missing'),
      );
      const result = await Effect.runPromise(
        registry.get('jira.issues')?.run(progressContext([])) ?? Effect.die('missing'),
      );

      expect(result).toMatchObject({ changed: false, inputCount: 3, outputCount: 3 });
      // The first detail read that finds no acli ends the batch.
      expect(calls.filter(({ args }) => args[2] === 'view')).toHaveLength(1);
      const { runs } = await Effect.runPromise(queryWorkFactRunStates({ dbPath: usageStorePath(home) }));
      expect(runs).toContainEqual(
        expect.objectContaining({
          disabled: true,
          message: 'acli not installed',
          observed: 0,
          sourceId: 'jira.issues',
        }),
      );
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });
});

describe('Claude transcript retention notice', () => {
  test('a Claude session pass reports the retention notice of its collector exactly once', async () => {
    const storeRoot = mkdtempSync(path.join(tmpdir(), 'engine-source-claude-retention-'));
    try {
      // `cleanupPeriodDays` is unset: Claude Code's 30-day default applies, so the notice is due.
      const storage = new TestMemoryStorage();
      storage.writeText('.claude/settings.json', JSON.stringify({ theme: 'dark' }));
      const source = createSessionSource({
        adapter: () => Effect.succeed(HARNESS_ADAPTERS.claude),
        dbPath: usageStorePath(storeRoot),
        detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
        id: 'claude.sessions',
        machine,
        now: () => new Date('2026-07-16T10:00:00.000Z'),
        storage,
      });

      const first = await Effect.runPromise(source.run(progressContext([])));
      const second = await Effect.runPromise(source.run(progressContext([])));

      for (const result of [first, second]) {
        expect(result.warnings.filter(({ code }) => code === 'claude.settings')).toEqual([
          expect.objectContaining({ code: 'claude.settings', message: expect.stringContaining('retention') }),
        ]);
      }

      storage.writeText('.claude/settings.json', JSON.stringify({ cleanupPeriodDays: 365 }));
      const kept = await Effect.runPromise(source.run(progressContext([])));
      expect(kept.warnings.map(({ code }) => code)).not.toContain('claude.settings');
    } finally {
      rmSync(storeRoot, { force: true, recursive: true });
    }
  });
});

describe('session launch evidence', () => {
  const PARENT = 'launch-parent';
  const claudeRow = (sourceSessionId: string) => ({
    ...normalizeUsageRow({
      calls: 1,
      cost: actualCost(null),
      date: new Date('2026-07-16T09:00:00.000Z'),
      durationMs: 60_000,
      endDate: new Date('2026-07-16T09:01:00.000Z'),
      harness: 'Claude Code',
      model: 'claude-sonnet-4-6',
      name: `Session ${sourceSessionId}`,
      project: 'fixture',
      provider: 'Claude sub',
      tokens: { in: 10, out: 5, cr: 0, cw: 0 },
    }),
    source: { harnessKey: 'claude', sourceSessionId },
  });
  const launchEdge = (launchKey: string, minute: number): SessionLaunchEdge => ({
    childSourceSessionId: `agent-${launchKey}`,
    evidence: 'claude-tool-call',
    kind: 'spawn',
    launchKey,
    occurredAt: `2026-07-16T09:0${minute}:00.000Z`,
    parentSourceSessionId: PARENT,
  });
  const storedLaunches = (dbPath: string) =>
    Effect.runPromise(
      querySessionLaunchEdges({
        dbPath,
        harnessKey: 'claude',
        machineId: machine.id,
        parentSourceSessionIds: [PARENT],
      }),
    );

  test('stores the collected evidence, and a pass whose only new facts are launch edges reports no change', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-source-launch-evidence-'));
    try {
      const dbPath = usageStorePath(home);
      let launchEvidence: SessionLaunchEvidence[] = [
        { complete: true, edges: [launchEdge('toolu-1', 1)], parentSourceSessionId: PARENT },
      ];
      const adapter: HarnessAdapter = {
        collectResult: Effect.sync(() => ({ launchEvidence, rows: [claudeRow(PARENT)], warnings: [] })),
        metadata: HARNESS_METADATA.claude,
      };
      const source = createSessionSource({
        adapter: () => Effect.succeed(adapter),
        dbPath,
        detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
        id: 'claude.sessions',
        machine,
        now: () => new Date('2026-07-16T10:00:00.000Z'),
        storage: createLocalHistoryStorage(home),
      });

      const first = await Effect.runPromise(source.run(progressContext([])));
      expect(first).toMatchObject({ changed: true });
      expect((await storedLaunches(dbPath)).edges).toEqual([launchEdge('toolu-1', 1)]);
      const { usageStoreGeneration } = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));

      launchEvidence = [
        { complete: false, edges: [launchEdge('toolu-1', 1), launchEdge('toolu-2', 2)], parentSourceSessionId: PARENT },
      ];
      const second = await Effect.runPromise(source.run(progressContext([])));

      expect(second.changed).toBe(false);
      expect(second.warnings.map(({ code }) => code)).not.toContain('launchEvidence.storeRefused');
      expect((await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).usageStoreGeneration).toBe(
        usageStoreGeneration,
      );
      expect(await storedLaunches(dbPath)).toMatchObject({
        edges: [launchEdge('toolu-1', 1), launchEdge('toolu-2', 2)],
        sessions: [{ complete: false, parentSourceSessionId: PARENT }],
      });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('reports evidence the store refused as one counted warning', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-source-launch-refused-'));
    try {
      const adapter: HarnessAdapter = {
        collectResult: Effect.sync(() => ({
          launchEvidence: [
            {
              complete: true,
              edges: [{ ...launchEdge('toolu-1', 1), parentSourceSessionId: 'other' }],
              parentSourceSessionId: PARENT,
            },
          ],
          rows: [claudeRow(PARENT)],
          warnings: [],
        })),
        metadata: HARNESS_METADATA.claude,
      };
      const source = createSessionSource({
        adapter: () => Effect.succeed(adapter),
        dbPath: usageStorePath(home),
        detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
        id: 'claude.sessions',
        machine,
        now: () => new Date('2026-07-16T10:00:00.000Z'),
        storage: createLocalHistoryStorage(home),
      });

      const result = await Effect.runPromise(source.run(progressContext([])));

      expect(result.warnings).toContainEqual(
        expect.objectContaining({
          code: 'launchEvidence.storeRefused',
          message:
            'Claude sessions: the usage store refused the launch evidence of 1 session(s); it was not stored this pass and usage is unaffected.',
        }),
      );
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('keeps the launch evidence of a Claude transcript after the transcript is deleted', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'engine-source-launch-pruned-'));
    try {
      const directory = path.join(home, '.claude', 'projects', '-work-project');
      mkdirSync(directory, { recursive: true });
      const transcript = path.join(directory, `${PARENT}.jsonl`);
      const record = (value: Record<string, unknown>) =>
        JSON.stringify({ cwd: '/work/project', sessionId: PARENT, ...value });
      writeFileSync(
        transcript,
        `${[
          record({
            message: { content: 'Review the module', role: 'user' },
            timestamp: '2026-07-16T09:00:00.000Z',
            type: 'user',
            uuid: 'user-1',
          }),
          record({
            message: {
              content: [{ id: 'toolu-launch', input: { description: 'Review' }, name: 'Agent', type: 'tool_use' }],
              id: 'message-1',
              model: 'claude-sonnet-4-6',
              usage: { input_tokens: 10, output_tokens: 5 },
            },
            parentUuid: 'user-1',
            requestId: 'request-1',
            timestamp: '2026-07-16T09:01:00.000Z',
            type: 'assistant',
            uuid: 'assistant-1',
          }),
          record({
            message: {
              content: [{ content: 'Launched', tool_use_id: 'toolu-launch', type: 'tool_result' }],
              role: 'user',
            },
            parentUuid: 'assistant-1',
            timestamp: '2026-07-16T09:01:10.000Z',
            toolUseResult: { agentId: 'child-1' },
            type: 'user',
            uuid: 'result-1',
          }),
        ].join('\n')}\n`,
      );
      const registry = await createRegistry(home);
      const run = () =>
        Effect.runPromise(registry.get('claude.sessions')?.run(progressContext([])) ?? Effect.die('missing'));
      const expected = {
        edges: [
          {
            childSourceSessionId: 'agent-child-1',
            evidence: 'claude-tool-call',
            kind: 'spawn',
            launchKey: 'toolu-launch',
            occurredAt: '2026-07-16T09:01:00.000Z',
            parentSourceSessionId: PARENT,
          },
        ],
        sessions: [{ complete: true, parentSourceSessionId: PARENT }],
        skipped: 0,
      };

      await run();
      expect(await storedLaunches(usageStorePath(home))).toMatchObject(expected);
      rmSync(transcript);
      await run();
      expect(await storedLaunches(usageStorePath(home))).toMatchObject(expected);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });
});

describe('Claude Desktop registry wakes', () => {
  const DESKTOP_NOW = new Date('2026-10-20T12:00:00.000Z');
  const desktopDirectory = (home: string): string =>
    path.join(home, '.config', 'Claude', 'claude-code-sessions', 'account-a', 'org-a');

  const writeDesktopSession = (home: string, sessionId: string, fields: Record<string, unknown> = {}): void => {
    mkdirSync(desktopDirectory(home), { recursive: true });
    writeFileSync(
      path.join(desktopDirectory(home), `${sessionId}.json`),
      JSON.stringify({
        cliSessionId: `cli-${sessionId}`,
        completedTurns: 1,
        createdAt: Date.UTC(2026, 9, 20, 9),
        cwd: '/home/fixture/work/project',
        isArchived: false,
        lastActivityAt: Date.UTC(2026, 9, 20, 10),
        sessionId,
        title: `Fixture: ${sessionId}`,
        titleSource: 'auto',
        ...fields,
      }),
    );
  };

  const declaredPullRequest = (prNumber: number, fields: Record<string, unknown> = {}) => ({
    host: 'github.com',
    own: true,
    prNumber,
    repo: 'fixture-org/fixture-repo',
    state: 'open',
    ...fields,
  });

  const runSource = async (source: ScheduledSource | undefined): Promise<unknown> =>
    (await Effect.runPromise(source?.run(progressContext([])) ?? Effect.die('missing source'))) as unknown;

  const wakeOf = (result: unknown): unknown => (result as { wake?: unknown }).wake;

  interface DesktopWakeFixture {
    /** One Claude Desktop sessions run; resolves to its result. */
    readonly desktop: () => Promise<unknown>;
    readonly home: string;
    /** One run of each fact producer, as the wakes would start them; each must succeed. */
    readonly producers: () => Promise<void>;
  }

  const withDesktopSource = async (
    label: string,
    use: (fixture: DesktopWakeFixture) => Promise<void>,
  ): Promise<void> => {
    const home = mkdtempSync(path.join(tmpdir(), `plan143-desktop-wake-${label}-`));
    try {
      writeDesktopSession(home, 'local_desktop-a', { prs: [declaredPullRequest(7)] });
      const registry = await createRegistry(home, {
        acliAvailable: () => true,
        codexLiveAvailable: () => false,
        ghAvailable: () => true,
        gitAvailable: () => true,
        now: () => DESKTOP_NOW,
        workFactProcessRunner: fakeWorkFactRunner([]),
      });
      await use({
        desktop: () => runSource(registry.get('claude.desktop-sessions')),
        home,
        producers: async () => {
          for (const producer of ['checkouts.status', 'github.pull-requests', 'jira.issues'] as const) {
            await runSource(registry.get(producer));
          }
        },
      });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  };

  test('the first changed run of the process wakes the three fact producers', async () => {
    await withDesktopSource('first', async ({ desktop }) => {
      expect(wakeOf(await desktop())).toEqual(['checkouts.status', 'github.pull-requests', 'jira.issues']);
    });
  });

  test('a turn-only change names no target a producer has not consumed and wakes nothing', async () => {
    await withDesktopSource('turn-only', async ({ desktop, home, producers }) => {
      await desktop();
      await producers();
      writeDesktopSession(home, 'local_desktop-a', {
        completedTurns: 2,
        lastActivityAt: Date.UTC(2026, 9, 20, 11),
        prs: [declaredPullRequest(7)],
      });
      const second = await desktop();
      expect(second).toMatchObject({ changed: false, outputCount: 1 });
      expect(wakeOf(second)).toBeUndefined();
    });
  });

  test('a new worktree path wakes only the checkout producer', async () => {
    await withDesktopSource('worktree', async ({ desktop, home, producers }) => {
      await desktop();
      await producers();
      writeDesktopSession(home, 'local_desktop-a', {
        prs: [declaredPullRequest(7)],
        worktreePath: '/home/fixture/work/project/.worktrees/feature',
      });
      expect(wakeOf(await desktop())).toEqual(['checkouts.status']);
    });
  });

  test('a new declared pull request whose branch names a Jira key wakes the pull request and Jira producers', async () => {
    await withDesktopSource('pull-request', async ({ desktop, home, producers }) => {
      await desktop();
      await producers();
      writeDesktopSession(home, 'local_desktop-a', {
        prs: [declaredPullRequest(7), declaredPullRequest(8, { branch: 'feat/FIX-123/wake' })],
      });
      expect(wakeOf(await desktop())).toEqual(['github.pull-requests', 'jira.issues']);
    });
  });

  test('a second session declaring an already declared pull request as its own wakes the pull request producer', async () => {
    await withDesktopSource('declaration', async ({ desktop, home, producers }) => {
      await desktop();
      await producers();
      writeDesktopSession(home, 'local_desktop-b', { prs: [declaredPullRequest(7)] });
      expect(wakeOf(await desktop())).toEqual(['github.pull-requests']);
    });
  });

  test('a wake no producer run followed is asked again by the next changed run', async () => {
    await withDesktopSource('unfollowed', async ({ desktop, home, producers }) => {
      await desktop();
      await producers();
      writeDesktopSession(home, 'local_desktop-a', { prs: [declaredPullRequest(7), declaredPullRequest(8)] });
      expect(wakeOf(await desktop())).toEqual(['github.pull-requests']);
      // The scheduler did not start the pull request producer (it was already running on older inputs, or
      // the run was a foreground collection): a later turn-only change still names an unconsumed target.
      writeDesktopSession(home, 'local_desktop-a', {
        completedTurns: 2,
        lastActivityAt: Date.UTC(2026, 9, 20, 11),
        prs: [declaredPullRequest(7), declaredPullRequest(8)],
      });
      expect(wakeOf(await desktop())).toEqual(['github.pull-requests']);
      await producers();
      writeDesktopSession(home, 'local_desktop-a', {
        completedTurns: 3,
        lastActivityAt: Date.UTC(2026, 9, 20, 11, 30),
        prs: [declaredPullRequest(7), declaredPullRequest(8)],
      });
      expect(wakeOf(await desktop())).toBeUndefined();
    });
  });

  test('a session beyond the sessions the producers read wakes them when it becomes one of them', async () => {
    await withDesktopSource('read-bound', async ({ desktop, home, producers }) => {
      // The producers read the 500 most recently active sessions. The oldest of 501 declares its own
      // pull request; the 500 others name the same checkout and pull request 7.
      writeDesktopSession(home, 'local_desktop-old', {
        lastActivityAt: Date.UTC(2026, 9, 19, 10),
        prs: [declaredPullRequest(9)],
      });
      for (let index = 0; index < 499; index += 1) {
        writeDesktopSession(home, `local_desktop-recent-${String(index)}`, { prs: [declaredPullRequest(7)] });
      }
      await desktop();
      await producers();
      writeDesktopSession(home, 'local_desktop-a', {
        completedTurns: 2,
        lastActivityAt: Date.UTC(2026, 9, 20, 11),
        prs: [declaredPullRequest(7)],
      });
      expect(wakeOf(await desktop())).toBeUndefined();
      writeDesktopSession(home, 'local_desktop-old', {
        completedTurns: 2,
        lastActivityAt: Date.UTC(2026, 9, 20, 11, 30),
        prs: [declaredPullRequest(9)],
      });
      expect(wakeOf(await desktop())).toEqual(['github.pull-requests']);
    });
  });

  test('a new target on a session tied with the last one the producers read wakes them', async () => {
    await withDesktopSource('read-bound-tie', async ({ desktop, home, producers }) => {
      // 501 sessions share one activity time and one checkout, so which 500 the producers read depends
      // on the store's tie order, not the sweep's. The last swept session moves to a new worktree:
      // whichever session the store leaves out, the wake decision must not lose this one.
      writeDesktopSession(home, 'local_desktop-a');
      for (let index = 0; index < 500; index += 1) {
        writeDesktopSession(home, `local_desktop-tie-${String(index).padStart(3, '0')}`);
      }
      await desktop();
      await producers();
      writeDesktopSession(home, 'local_desktop-tie-499', {
        worktreePath: '/home/fixture/work/project/.worktrees/feature',
      });
      expect(wakeOf(await desktop())).toEqual(['checkouts.status']);
    });
  });

  test('a tied session the producers never read does not wake them on every changed run', async () => {
    await withDesktopSource('read-bound-tie-unread', async ({ desktop, home, producers }) => {
      // local_z names its own checkout and is stored before 500 sessions sharing its activity time. The
      // store breaks the tie by its row id, so the producers read the 500 later ones and never local_z.
      writeDesktopSession(home, 'local_desktop-a');
      writeDesktopSession(home, 'local_z', { worktreePath: '/home/fixture/work/project/.worktrees/unread' });
      await desktop();
      for (let index = 0; index < 500; index += 1) {
        writeDesktopSession(home, `local_desktop-tie-${String(index).padStart(3, '0')}`);
      }
      await desktop();
      await producers();
      writeDesktopSession(home, 'local_desktop-tie-000', { completedTurns: 2 });
      expect(wakeOf(await desktop())).toBeUndefined();
    });
  });

  test('two registry files of one Desktop session do not hide a session the producers read', async () => {
    await withDesktopSource('read-bound-duplicate', async ({ desktop, home, producers }) => {
      // 500 recent files hold 499 sessions: two files share one session id, and the store keeps one row
      // for them. The producers therefore also read the older local_desktop-a.
      writeDesktopSession(home, 'local_desktop-a', { lastActivityAt: Date.UTC(2026, 9, 19, 10) });
      writeDesktopSession(home, 'local_desktop-dup-x', { sessionId: 'local_desktop-dup' });
      writeDesktopSession(home, 'local_desktop-dup-y', { sessionId: 'local_desktop-dup' });
      for (let index = 0; index < 498; index += 1) {
        writeDesktopSession(home, `local_desktop-recent-${String(index).padStart(3, '0')}`);
      }
      await desktop();
      await producers();
      writeDesktopSession(home, 'local_desktop-a', {
        lastActivityAt: Date.UTC(2026, 9, 19, 10),
        worktreePath: '/home/fixture/work/project/.worktrees/feature',
      });
      expect(wakeOf(await desktop())).toEqual(['checkouts.status']);
    });
  });

  test('a target only the file the store overwrote named does not wake the producers on every changed run', async () => {
    await withDesktopSource('duplicate-unread', async ({ desktop, home, producers }) => {
      // Two files share one session id and name different checkouts: the store keeps one row, so the
      // producers read only one of the two checkouts.
      writeDesktopSession(home, 'local_desktop-a');
      writeDesktopSession(home, 'local_desktop-dup-x', {
        sessionId: 'local_desktop-dup',
        worktreePath: '/home/fixture/work/project/.worktrees/x',
      });
      writeDesktopSession(home, 'local_desktop-dup-y', {
        sessionId: 'local_desktop-dup',
        worktreePath: '/home/fixture/work/project/.worktrees/y',
      });
      await desktop();
      await producers();
      writeDesktopSession(home, 'local_desktop-a', { completedTurns: 2 });
      expect(wakeOf(await desktop())).toBeUndefined();
    });
  });

  test('a stored session whose registry file is gone wakes the producers when they come to read it', async () => {
    await withDesktopSource('read-bound-stale', async ({ desktop, home, producers }) => {
      // local_desktop-q is older than 500 others, so the producers do not read it. Its file goes away, but
      // its row stays; a newer session then moves behind it, which brings it into what the producers read.
      writeDesktopSession(home, 'local_desktop-q', {
        lastActivityAt: Date.UTC(2026, 9, 19, 10),
        worktreePath: '/home/fixture/work/project/.worktrees/q',
      });
      writeDesktopSession(home, 'local_desktop-a');
      for (let index = 0; index < 499; index += 1) {
        writeDesktopSession(home, `local_desktop-recent-${String(index).padStart(3, '0')}`);
      }
      await desktop();
      await producers();
      rmSync(path.join(desktopDirectory(home), 'local_desktop-q.json'));
      writeDesktopSession(home, 'local_desktop-recent-000', { lastActivityAt: Date.UTC(2026, 9, 19, 9) });
      expect(wakeOf(await desktop())).toEqual(['checkouts.status']);
    });
  });

  test('a changed registry whose sessions cannot be read back asks every producer to wake and says so', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'plan143-desktop-wake-unreadable-'));
    try {
      const dbPath = path.join(directory, 'usage.sqlite');
      writeFileSync(dbPath, 'not a database');
      const decide = (changedRows: number) =>
        Effect.runPromise(
          decideDesktopWake({ changedRows, dbPath, desktopWake: createDesktopWakeLedger(), machine, now: DESKTOP_NOW }),
        );
      expect(await decide(0)).toEqual({ wake: [], warnings: [] });
      const failed = await decide(1);
      expect(failed).toEqual({
        wake: ['checkouts.status', 'github.pull-requests', 'jira.issues'],
        warnings: [{ operation: 'claudeDesktopSessions.wakeReadFailed' }],
      });
      // What the operator reads: the failed read, never a rejected local record.
      expect(sanitizeSourceWarnings('Claude Desktop sessions', failed.warnings)).toEqual([
        {
          code: 'claudeDesktopSessions.wakeReadFailed',
          message:
            'Claude Desktop sessions could not be read back after the import; every work fact producer was asked to read them itself.',
        },
      ]);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });
});
