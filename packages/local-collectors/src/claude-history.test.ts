import { afterEach, describe, expect, test } from 'bun:test';
import { appendFile, mkdtemp, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readClaudeSessionAnalysis, readClaudeSessionFile } from '@ai-usage/local-machine/claude-session-analysis';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { HARNESS_FIXTURE_PRIVATE_PROMPT_SENTINEL, seedHarnessHome } from '@ai-usage/local-machine/testing/harness-home';
import { serializeUsageRow } from '@ai-usage/report-core/report-data';
import {
  compareSessionProjectionFacts,
  parseSessionDetail,
  sessionProjectionFactsForSerializedRow,
} from '@ai-usage/report-core/session-detail';
import { Effect } from 'effect';
import { collectClaudeResult } from './collectors/claude';
import { claudeRowCopyUsage } from './collectors/claude-copies';

/** The rows of one Claude collection pass. */
const collectClaudeRows = collectClaudeResult.pipe(Effect.map((result) => result.rows));

const homes: string[] = [];

afterEach(async () => {
  for (const home of homes.splice(0)) {
    await rm(home, { force: true, recursive: true });
  }
});

const makeHome = async (): Promise<string> => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'ai-usage-claude-detail-'));
  homes.push(home);
  return home;
};

const run = <A, E>(effect: Effect.Effect<A, E, LocalHistoryStorage>, home: string) =>
  Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))));

// Rewrites the current per-file cache so each transcript entry carries the rows an older
// cache version would have held for that unchanged file.
const withLegacyRows = (
  cache: { entries: Record<string, { fingerprint: string; reading: { rows: unknown[] } }> },
  legacyRows: { source?: { sourceSessionId?: string | null } }[],
  version: number,
) => ({
  ...cache,
  entries: Object.fromEntries(
    Object.entries(cache.entries).map(([filePath, entry]) => [
      filePath,
      {
        ...entry,
        reading: {
          ...entry.reading,
          rows: legacyRows.filter((row) => row.source?.sourceSessionId === path.basename(filePath, '.jsonl')),
        },
      },
    ]),
  ),
  version,
});

describe('readClaudeSessionAnalysis', () => {
  test('recollects previously unpriced Sonnet 5.5 rows from an older cost cache', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['claude'] });
    const transcript = Bun.file(fixture.paths.claudeRootTranscript);
    await Bun.write(
      fixture.paths.claudeRootTranscript,
      (await transcript.text())
        .replaceAll('claude-sonnet-4-6', 'claude-sonnet-5-5')
        .replaceAll('claude-opus-4-1', 'claude-sonnet-5-5'),
    );
    await run(collectClaudeRows, home);

    const cachePath = path.join(home, '.config', 'ai-usage', 'claude-cache.json');
    const cache: {
      version: number;
      entries: Record<
        string,
        {
          reading: {
            rows: {
              costApprox: number;
              costKnown: boolean;
              modelSegments?: { costApprox: number; costKnown: boolean }[];
            }[];
          };
        }
      >;
    } = await Bun.file(cachePath).json();
    cache.version = 11;
    for (const entry of Object.values(cache.entries)) {
      for (const row of entry.reading.rows) {
        row.costApprox = 0;
        row.costKnown = false;
        for (const segment of row.modelSegments ?? []) {
          segment.costApprox = 0;
          segment.costKnown = false;
        }
      }
    }
    await Bun.write(cachePath, JSON.stringify(cache));

    // No transcript changes: a per-file cache hit must not retain the old zero cost.
    const row = (await run(collectClaudeRows, home)).find(
      ({ source }) => source?.sourceSessionId === fixture.ids.claude,
    );
    expect(row?.model).toBe('claude-sonnet-5-5');
    expect(row?.costKnown).toBe(true);
    expect(row?.costApprox).toBeCloseTo(0.000_663_5, 10);
    expect(row?.modelSegments?.[0]?.costKnown).toBe(true);
  });

  test('reads one bounded transcript and returns the same semantic facts without caching prompts', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['claude'] });
    const analysis = await run(readClaudeSessionAnalysis(fixture.ids.claude), home);

    expect(analysis?.detail.sourceSessionId).toBe(fixture.ids.claude);
    expect(analysis?.detail.durationStatus).toBe('partial');
    expect(analysis?.detail.prompts.map(({ text }) => text)).toEqual([
      HARNESS_FIXTURE_PRIVATE_PROMPT_SENTINEL,
      'Add the golden assertions',
    ]);
    expect(analysis?.projection).toMatchObject({ calls: 2, tools: 1, turns: 2 });
    expect(analysis?.projection.tokens).toEqual({ cacheRead: 35, cacheWrite: 12, input: 140, output: 35, total: 222 });
    expect(() => parseSessionDetail(JSON.parse(JSON.stringify(analysis?.detail)))).not.toThrow();
  });

  test('returns null for invalid and missing identities', async () => {
    const home = await makeHome();
    await seedHarnessHome(home, { harnesses: ['claude'] });
    expect(await run(readClaudeSessionAnalysis('../escape'), home)).toBeNull();
    expect(await run(readClaudeSessionAnalysis('missing-session'), home)).toBeNull();
  });

  test('reparses version 12 caches and retains final streamed output on warm reads', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['claude'] });
    const legacyRows = await run(collectClaudeRows, home);
    await appendFile(
      fixture.paths.claudeRootTranscript,
      `${JSON.stringify({
        type: 'assistant',
        timestamp: '2026-07-01T08:01:01.000Z',
        uuid: 'claude-assistant-final-output',
        parentUuid: 'claude-user-1',
        requestId: 'claude-request-1',
        message: {
          id: 'claude-message-1',
          model: 'claude-sonnet-4-6',
          usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 30, cache_creation_input_tokens: 10 },
        },
      })}\n`,
    );
    const freshRows = await run(collectClaudeRows, home);
    const rootRow = freshRows.find(({ source }) => source?.sourceSessionId === fixture.ids.claude);
    expect(rootRow).toMatchObject({ calls: 2, tokIn: 140, tokCr: 35, tokCw: 12, tokOut: 65 });
    const analysis = await run(readClaudeSessionAnalysis(fixture.ids.claude), home);
    expect(analysis?.projection.tokens).toEqual({ input: 140, cacheRead: 35, cacheWrite: 12, output: 65, total: 252 });

    const cachePath = path.join(home, '.config', 'ai-usage', 'claude-cache.json');
    const cache = await Bun.file(cachePath).json();
    // Preserve the current per-file fingerprints but restore the pre-append
    // rows, which stand in for the undercounted output a version 12 cache holds
    // for these unchanged files.
    await Bun.write(cachePath, JSON.stringify(withLegacyRows(cache, legacyRows, 12)));
    expect(await run(collectClaudeRows, home)).toEqual(freshRows);
    expect((await Bun.file(cachePath).json()).version).toBe(29);
    expect(await run(collectClaudeRows, home)).toEqual(freshRows);
  });

  test('reparses version 13 caches and counts a tool use streamed in a later record', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['claude'] });
    const legacyRows = await run(collectClaudeRows, home);
    await appendFile(
      fixture.paths.claudeRootTranscript,
      `${JSON.stringify({
        type: 'assistant',
        timestamp: '2026-07-01T08:01:01.000Z',
        uuid: 'claude-assistant-streamed-tool',
        parentUuid: 'claude-assistant-1',
        requestId: 'claude-request-1',
        message: {
          id: 'claude-message-1',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'tool_use', id: 'toolu-streamed', name: 'Grep', input: {} }],
          usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 10 },
        },
      })}\n`,
    );
    const freshRows = await run(collectClaudeRows, home);
    const rootRow = freshRows.find(({ source }) => source?.sourceSessionId === fixture.ids.claude);
    expect(rootRow).toMatchObject({ calls: 2, tools: 2 });
    const analysis = await run(readClaudeSessionAnalysis(fixture.ids.claude), home);
    expect(analysis?.projection).toMatchObject({ calls: 2, tools: 2 });

    const cachePath = path.join(home, '.config', 'ai-usage', 'claude-cache.json');
    const cache = await Bun.file(cachePath).json();
    // Preserve the current per-file fingerprints but restore the pre-append
    // rows, which stand in for the missing tool a version 13 cache holds for
    // these unchanged files.
    await Bun.write(cachePath, JSON.stringify(withLegacyRows(cache, legacyRows, 13)));
    expect(await run(collectClaudeRows, home)).toEqual(freshRows);
    expect((await Bun.file(cachePath).json()).version).toBe(29);
  });

  test('surfaces a typed failure for a no-follow unsafe transcript', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['claude'] });
    const target = `${fixture.paths.claudeRootTranscript}.target`;
    await Bun.write(target, '{}\n');
    await rm(fixture.paths.claudeRootTranscript);
    await symlink(target, fixture.paths.claudeRootTranscript);

    const exit = await Effect.runPromiseExit(
      readClaudeSessionAnalysis(fixture.ids.claude).pipe(
        Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home)),
      ),
    );
    expect(exit._tag).toBe('Failure');
    expect(JSON.stringify(exit)).toContain('readClaudeSessionAnalysis.unsafeFile');
  });

  test('demonstrates report match, exact local divergence, and match after recollection', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['claude'] });
    const storage = createLocalHistoryStorage(home);
    const collect = () =>
      Effect.runPromise(collectClaudeRows.pipe(Effect.provideService(LocalHistoryStorage, storage)));
    const analyze = () =>
      Effect.runPromise(
        readClaudeSessionAnalysis(fixture.ids.claude).pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
    const initialRow = (await collect()).find(({ source }) => source?.sourceSessionId === fixture.ids.claude);
    const initialAnalysis = await analyze();
    if (!(initialRow && initialAnalysis)) {
      throw new Error('Expected Claude row and analysis');
    }
    const { projectPath: _initialProjectPath, source: _initialSource, ...initialRowWithoutSource } = initialRow;
    const initialProjection = sessionProjectionFactsForSerializedRow(serializeUsageRow(initialRowWithoutSource));
    expect(compareSessionProjectionFacts(initialProjection, initialAnalysis.projection).status).toBe('matches-report');

    await appendFile(
      fixture.paths.claudeRootTranscript,
      `${JSON.stringify({
        type: 'assistant',
        timestamp: '2026-07-01T08:04:40.000Z',
        uuid: 'claude-assistant-after-report',
        parentUuid: 'claude-user-2',
        requestId: 'claude-request-after-report',
        message: {
          id: 'claude-message-after-report',
          model: 'claude-opus-4-1',
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      })}\n`,
    );
    const changedAnalysis = await analyze();
    expect(changedAnalysis).not.toBeNull();
    expect(compareSessionProjectionFacts(initialProjection, changedAnalysis!.projection).status).toBe(
      'differs-from-report',
    );

    const updatedRow = (await collect()).find(({ source }) => source?.sourceSessionId === fixture.ids.claude);
    if (!updatedRow) {
      throw new Error('Expected recollected Claude row');
    }
    const { projectPath: _updatedProjectPath, source: _updatedSource, ...updatedRowWithoutSource } = updatedRow;
    const updatedProjection = sessionProjectionFactsForSerializedRow(serializeUsageRow(updatedRowWithoutSource));
    expect(compareSessionProjectionFacts(updatedProjection, changedAnalysis!.projection).status).toBe('matches-report');
  });

  describe('a forked session', () => {
    const ORIGIN = 'origin-1';
    const FORK = 'fork-1';
    const record = (index: number, sessionId: string, fields: Record<string, unknown>) => ({
      timestamp: `2026-07-02T09:0${index}:00.000Z`,
      uuid: `origin-record-${index}`,
      parentUuid: index === 0 ? null : `origin-record-${index - 1}`,
      sessionId,
      ...fields,
    });
    const call = (index: number, sessionId: string, inputTokens: number) =>
      record(index, sessionId, {
        type: 'assistant',
        requestId: `request-${index}`,
        message: {
          id: `message-${index}`,
          model: 'claude-sonnet-4-6',
          usage: { input_tokens: inputTokens, output_tokens: 5 },
        },
      });
    const prompt = (index: number, sessionId: string, content: string) =>
      record(index, sessionId, { type: 'user', message: { role: 'user', content } });
    const originRecords = () => [
      prompt(0, ORIGIN, 'Review the fixture module'),
      call(1, ORIGIN, 100),
      call(2, ORIGIN, 200),
    ];
    /** The origin's records copied into the fork with the fork's ids; `marked` adds the `forkedFrom` mark. */
    const copies = (marked: boolean) =>
      originRecords().map((entry, index) => ({
        ...entry,
        uuid: `fork-copy-${index}`,
        sessionId: FORK,
        ...(marked ? { forkedFrom: { sessionId: ORIGIN, messageUuid: entry.uuid } } : {}),
      }));
    const ownRecords = () => [
      { ...prompt(5, FORK, 'Continue with the next step'), uuid: 'fork-user-5', parentUuid: 'fork-copy-2' },
      { ...call(6, FORK, 30), uuid: 'fork-assistant-6', parentUuid: 'fork-user-5' },
    ];
    const forkRecords = (marked: boolean) => [
      ...copies(marked),
      { type: 'atis-latch', sessionId: FORK },
      ...ownRecords(),
    ];
    const stage = async (home: string, id: string, records: readonly unknown[]) =>
      Bun.write(
        path.join(home, '.claude', 'projects', 'fixture', `${id}.jsonl`),
        `${records.map((entry) => JSON.stringify(entry)).join('\n')}\n`,
      );
    const forkRow = (rows: Awaited<ReturnType<typeof collectOnce>>) =>
      rows.find(({ source }) => source?.sourceSessionId === FORK);
    const collectOnce = (home: string) => run(collectClaudeRows, home);

    test('reparses version 26 caches that counted the replayed calls in the fork', async () => {
      const home = await makeHome();
      await stage(home, ORIGIN, originRecords());
      await stage(home, FORK, forkRecords(false));
      const legacyRows = await collectOnce(home);
      expect(forkRow(legacyRows)).toMatchObject({ calls: 3 });

      await stage(home, FORK, forkRecords(true));
      const freshRows = await collectOnce(home);
      expect(forkRow(freshRows)).toMatchObject({ calls: 1, tokIn: 30 });

      const cachePath = path.join(home, '.config', 'ai-usage', 'claude-cache.json');
      const cache = await Bun.file(cachePath).json();
      // Current fingerprints, inflated rows: what a version 26 cache holds for the unchanged files.
      await Bun.write(cachePath, JSON.stringify(withLegacyRows(cache, legacyRows, 26)));
      expect(await collectOnce(home)).toEqual(freshRows);
      expect((await Bun.file(cachePath).json()).version).toBe(29);
    });

    test("matches the fork's report row and reads only its own round", async () => {
      const home = await makeHome();
      await stage(home, ORIGIN, originRecords());
      await stage(home, FORK, forkRecords(true));
      const row = forkRow(await collectOnce(home));
      const analysis = await run(readClaudeSessionAnalysis(FORK), home);
      if (!(row && analysis)) {
        throw new Error('Expected the fork row and its analysis');
      }
      const { projectPath: _projectPath, source: _source, ...rowWithoutSource } = row;
      const projection = sessionProjectionFactsForSerializedRow(serializeUsageRow(rowWithoutSource));
      expect(compareSessionProjectionFacts(projection, analysis.projection).status).toBe('matches-report');
      expect(analysis.projection).toMatchObject({ calls: 1, turns: 1 });
      expect(analysis.detail.prompts).toHaveLength(1);
      // The single parse keeps the replayed prefix out of the fork's totals.
      expect(usageTotals(row)).toEqual({
        calls: 1,
        costApprox: 0.000_165,
        tokCr: 0,
        tokCw: 0,
        tokIn: 30,
        tokOut: 5,
        turns: 1,
      });
    });
  });
});

/** The token, cost, call and turn totals of one Usage row: no step of plan 146 A may change them. */
const usageTotals = (row: {
  calls: number;
  costApprox: number;
  tokCr: number;
  tokCw: number;
  tokIn: number;
  tokOut: number;
  turns: number;
}) => ({
  calls: row.calls,
  // Rounded to 1e-10 so a floating-point sum order cannot hide or fake a cost change.
  costApprox: Math.round(row.costApprox * 1e10) / 1e10,
  tokCr: row.tokCr,
  tokCw: row.tokCw,
  tokIn: row.tokIn,
  tokOut: row.tokOut,
  turns: row.turns,
});

type CollectedRow = Awaited<ReturnType<typeof runCollection>>['rows'][number];

const runCollection = (home: string) => run(collectClaudeResult, home);

/** The projection facts the report holds for a collected row, as the detail consistency check reads them. */
const reportProjection = (row: CollectedRow) => {
  const { projectPath: _projectPath, source: _source, ...rowWithoutSource } = row;
  return sessionProjectionFactsForSerializedRow(serializeUsageRow(rowWithoutSource));
};

describe('one Claude reading for collection and detail (plan 146 packet A characterization)', () => {
  const lines = (records: readonly unknown[]): string =>
    `${records.map((entry) => JSON.stringify(entry)).join('\n')}\n`;
  const stageFile = async (home: string, relative: string, text: string): Promise<void> => {
    await Bun.write(path.join(home, '.claude', 'projects', relative), text);
  };
  const keepHistory = (home: string) =>
    Bun.write(path.join(home, '.claude', 'settings.json'), JSON.stringify({ cleanupPeriodDays: 3650 }));
  const at = (second: number) => `2026-07-03T10:00:${String(second).padStart(2, '0')}.000Z`;
  const userPrompt = (id: string, second: number, fields: Record<string, unknown> = {}) => ({
    type: 'user',
    timestamp: at(second),
    uuid: `${id}-user-${second}`,
    message: { role: 'user', content: `Synthetic prompt ${second}` },
    ...fields,
  });
  const reply = (
    id: string,
    second: number,
    parentUuid: string | null,
    content: unknown[] = [],
    fields: Record<string, unknown> = {},
  ) => ({
    type: 'assistant',
    timestamp: at(second),
    uuid: `${id}-assistant-${second}`,
    parentUuid,
    requestId: `${id}-request-${second}`,
    message: {
      id: `${id}-message-${second}`,
      model: 'claude-sonnet-4-6',
      content,
      usage: {
        input_tokens: 40 + second,
        output_tokens: 7,
        cache_read_input_tokens: 3,
        cache_creation_input_tokens: 2,
      },
    },
    ...fields,
  });
  const rowFor = (rows: readonly CollectedRow[], sourceSessionId: string): CollectedRow => {
    const row = rows.find(({ source }) => source?.sourceSessionId === sourceSessionId);
    if (!row) {
      throw new Error(`Expected a collected row for ${sourceSessionId}`);
    }
    return row;
  };
  /** The detail of one session and how its projection compares with the collected row. */
  const analyzeAgainstReport = async (home: string, row: CollectedRow, sourceSessionId: string) => {
    const analysis = await run(readClaudeSessionAnalysis(sourceSessionId), home);
    if (!analysis) {
      throw new Error(`Expected an analysis for ${sourceSessionId}`);
    }
    return { analysis, status: compareSessionProjectionFacts(reportProjection(row), analysis.projection).status };
  };

  test('fixture 1: a transcript in a git checkout resolves its repository and matches its report row', async () => {
    const home = await makeHome();
    await keepHistory(home);
    await Bun.write(
      path.join(home, 'checkout', '.git', 'config'),
      '[remote "origin"]\n\turl = https://github.com/synthetic/fixture.git\n',
    );
    const root = path.join(home, 'checkout');
    const package_ = path.join(root, 'packages', 'app');
    await stageFile(
      home,
      'checkout/in-checkout.jsonl',
      lines([
        userPrompt('in-checkout', 0, { cwd: root, gitBranch: 'feat/one' }),
        reply('in-checkout', 1, 'in-checkout-user-0', [], { cwd: root, gitBranch: 'feat/one' }),
        userPrompt('in-checkout', 2, { cwd: package_, gitBranch: 'feat/one', parentUuid: 'in-checkout-assistant-1' }),
        reply('in-checkout', 3, 'in-checkout-user-2', [], { cwd: package_, gitBranch: 'feat/one' }),
      ]),
    );
    const row = rowFor((await runCollection(home)).rows, 'in-checkout');
    expect(row.source?.vcs).toMatchObject({
      branches: [expect.objectContaining({ name: 'feat/one' })],
      partial: false,
      repository: expect.objectContaining({ ownerPath: 'synthetic/fixture' }),
    });
    expect(usageTotals(row)).toEqual({
      calls: 2,
      costApprox: 0.000_478_8,
      tokCr: 6,
      tokCw: 4,
      tokIn: 84,
      tokOut: 14,
      turns: 2,
    });
    expect((await analyzeAgainstReport(home, row, 'in-checkout')).status).toBe('matches-report');
  });

  test('fixture 2: launches whose tool result is absent, named only by sidecar files', async () => {
    const home = await makeHome();
    await keepHistory(home);
    // A Workflow fan-out whose result (and so its run id) was never recorded; its agent's sidecar lies
    // under `subagents/workflows/<run>/`.
    await stageFile(
      home,
      'fixture/workflow-parent.jsonl',
      lines([
        userPrompt('workflow-parent', 0),
        reply('workflow-parent', 1, 'workflow-parent-user-0', [
          { type: 'tool_use', id: 'toolu_workflow', name: 'Workflow', input: { name: 'synthetic' } },
        ]),
      ]),
    );
    await stageFile(
      home,
      'fixture/workflow-parent/subagents/workflows/run-1/agent-w1.meta.json',
      JSON.stringify({ agentType: 'Reviewer', description: 'Synthetic review' }),
    );
    await stageFile(
      home,
      'fixture/workflow-parent/subagents/workflows/run-1/agent-w1.jsonl',
      lines([reply('agent-w1', 5, null, [], { isSidechain: true })]),
    );
    // A Task launch whose result was dropped; only the sidecar's `toolUseId` names its agent.
    await stageFile(
      home,
      'fixture/task-parent.jsonl',
      lines([
        userPrompt('task-parent', 0),
        reply('task-parent', 1, 'task-parent-user-0', [
          { type: 'tool_use', id: 'toolu_task', name: 'Task', input: { description: 'Synthetic task' } },
        ]),
      ]),
    );
    await stageFile(
      home,
      'fixture/task-parent/subagents/agent-t1.meta.json',
      JSON.stringify({ agentType: 'Explore', description: 'Synthetic task', toolUseId: 'toolu_task' }),
    );
    await stageFile(
      home,
      'fixture/task-parent/subagents/agent-t1.jsonl',
      lines([reply('agent-t1', 6, null, [], { isSidechain: true })]),
    );

    const result = await runCollection(home);
    const workflowChild = rowFor(result.rows, 'agent-w1');
    const taskChild = rowFor(result.rows, 'agent-t1');
    // Changed by packet A (before: no parent on either child): the sidecars prove both parents.
    expect(workflowChild.source?.parentSourceSessionId).toBe('workflow-parent');
    expect(taskChild.source?.parentSourceSessionId).toBe('task-parent');
    // Changed by packet A (before: 2 sessions): the Task parent's launch is attributed through its
    // sidecar; the Workflow parent stays partial, since its result never named the run.
    expect(result.warnings).toEqual([
      expect.objectContaining({ affectedSessions: 1, operation: 'claude.lineage-partial' }),
    ]);
    // Changed by packet A (before: the Task edge had no child and an incomplete capture): the Task
    // launch names its child and its capture is complete.
    expect(
      result.launchEvidence.toSorted((left, right) =>
        left.parentSourceSessionId.localeCompare(right.parentSourceSessionId),
      ),
    ).toEqual([
      { complete: true, edges: [], parentSourceSessionId: 'agent-t1' },
      { complete: true, edges: [], parentSourceSessionId: 'agent-w1' },
      {
        complete: true,
        edges: [expect.objectContaining({ childSourceSessionId: 'agent-t1', launchKey: 'toolu_task', kind: 'spawn' })],
        parentSourceSessionId: 'task-parent',
      },
      {
        complete: false,
        edges: [expect.objectContaining({ childSourceSessionId: null, launchKey: 'toolu_workflow', kind: 'spawn' })],
        parentSourceSessionId: 'workflow-parent',
      },
    ]);
    expect(usageTotals(rowFor(result.rows, 'workflow-parent'))).toEqual({
      calls: 1,
      costApprox: 0.000_236_4,
      tokCr: 3,
      tokCw: 2,
      tokIn: 41,
      tokOut: 7,
      turns: 1,
    });
    expect(usageTotals(workflowChild)).toEqual({
      calls: 1,
      costApprox: 0.000_248_4,
      tokCr: 3,
      tokCw: 2,
      tokIn: 45,
      tokOut: 7,
      turns: 0,
    });
    expect(usageTotals(taskChild)).toEqual({
      calls: 1,
      costApprox: 0.000_251_4,
      tokCr: 3,
      tokCw: 2,
      tokIn: 46,
      tokOut: 7,
      turns: 0,
    });

    // The detail already reads the sidecars: both children are listed.
    const workflow = await analyzeAgainstReport(home, rowFor(result.rows, 'workflow-parent'), 'workflow-parent');
    expect(workflow.status).toBe('matches-report');
    const workflowAnalysis = workflow.analysis;
    expect(workflowAnalysis.detail.children.map(({ sourceSessionId }) => sourceSessionId)).toEqual(['agent-w1']);
    expect(workflowAnalysis.detail.coverage.childDiscovery.reasons).toEqual(['child-result-missing']);
    const task = await analyzeAgainstReport(home, rowFor(result.rows, 'task-parent'), 'task-parent');
    expect(task.status).toBe('matches-report');
    const taskAnalysis = task.analysis;
    expect(taskAnalysis.detail.children.map(({ sourceSessionId }) => sourceSessionId)).toEqual(['agent-t1']);
    expect(taskAnalysis.detail.coverage.childDiscovery.status).toBe('complete');
    expect((await analyzeAgainstReport(home, workflowChild, 'agent-w1')).status).toBe('matches-report');
    expect((await analyzeAgainstReport(home, taskChild, 'agent-t1')).status).toBe('matches-report');
  });

  test('fixture 3: a sub-agent transcript copied under two parents, one copy a prefix of the other', async () => {
    const home = await makeHome();
    await keepHistory(home);
    for (const parent of ['copy-parent-1', 'copy-parent-2']) {
      await stageFile(
        home,
        `fixture/${parent}.jsonl`,
        lines([userPrompt(parent, 0), reply(parent, 1, `${parent}-user-0`)]),
      );
    }
    const first = reply('agent-c1', 2, null, [], { isSidechain: true, sessionId: 'copy-parent-1' });
    const second = reply('agent-c1', 3, 'agent-c1-assistant-2', [], { isSidechain: true, sessionId: 'copy-parent-1' });
    await stageFile(home, 'fixture/copy-parent-1/subagents/agent-c1.jsonl', lines([first]));
    await stageFile(home, 'fixture/copy-parent-2/subagents/agent-c1.jsonl', lines([first, second]));

    const row = rowFor((await runCollection(home)).rows, 'agent-c1');
    // Collection keeps the more complete copy.
    expect(usageTotals(row)).toEqual({
      calls: 2,
      costApprox: 0.000_481_8,
      tokCr: 6,
      tokCw: 4,
      tokIn: 85,
      tokOut: 14,
      turns: 0,
    });
    // Changed by packet A (before: the detail failed with `readClaudeSessionAnalysis.ambiguous`): the
    // detail applies the same copy rule and shows the copy collection kept.
    const { analysis, status } = await analyzeAgainstReport(home, row, 'agent-c1');
    expect(status).toBe('matches-report');
    expect(analysis.projection).toMatchObject({ calls: 2 });
  });

  test('fixture 4: a transcript with one unparseable line', async () => {
    const home = await makeHome();
    await keepHistory(home);
    await stageFile(
      home,
      'fixture/torn-line.jsonl',
      `${lines([userPrompt('torn-line', 0), reply('torn-line', 1, 'torn-line-user-0')])}{"type":"assistant","timestamp":\n`,
    );
    const result = await runCollection(home);
    const row = rowFor(result.rows, 'torn-line');
    // Collection counts the line: it may have been a Skill call, and it leaves the launch capture partial.
    expect(result.warnings).toEqual([
      expect.objectContaining({ harness: 'claude', operation: 'skillObservationValidation' }),
    ]);
    expect(result.launchEvidence).toEqual([{ complete: false, edges: [], parentSourceSessionId: 'torn-line' }]);
    expect(usageTotals(row)).toEqual({
      calls: 1,
      costApprox: 0.000_236_4,
      tokCr: 3,
      tokCw: 2,
      tokIn: 41,
      tokOut: 7,
      turns: 1,
    });
    const { analysis, status } = await analyzeAgainstReport(home, row, 'torn-line');
    expect(status).toBe('matches-report');
    // Changed by packet A (before: complete, the line dropped silently): the detail reports the line
    // it could not read, and its projection still equals the row. The torn line is not JSON, so its
    // reason is `record-malformed` (before the split: `record-oversized` for every lost line).
    expect(analysis.detail.coverage.grouping).toEqual({
      omittedCount: 1,
      reasons: ['record-malformed'],
      status: 'partial',
    });
  });

  test('a child its parent only messaged is linked when a sidecar names it, and a messaged name alone is not', async () => {
    const home = await makeHome();
    await keepHistory(home);
    await stageFile(
      home,
      'fixture/message-parent.jsonl',
      lines([
        userPrompt('message-parent', 0),
        reply('message-parent', 1, 'message-parent-user-0', [
          {
            type: 'tool_use',
            id: 'toolu_message_agent',
            name: 'SendMessage',
            input: { to: 'm1', summary: 'Continue' },
          },
          {
            type: 'tool_use',
            id: 'toolu_message_name',
            name: 'SendMessage',
            input: { to: 'researcher', summary: 'Hello' },
          },
        ]),
      ]),
    );
    await stageFile(
      home,
      'fixture/message-parent/subagents/agent-m1.meta.json',
      JSON.stringify({ agentType: 'Explore' }),
    );
    await stageFile(
      home,
      'fixture/message-parent/subagents/agent-m1.jsonl',
      lines([reply('agent-m1', 4, null, [], { isSidechain: true })]),
    );
    const result = await runCollection(home);
    expect(rowFor(result.rows, 'agent-m1').source?.parentSourceSessionId).toBe('message-parent');
    // The messaged name `researcher` is no declared child, so it names no absent session.
    expect(result.warnings).toEqual([]);
  });

  test('a sidecar copied under a second parent never contests a recorded parent or an explicit launch', async () => {
    const home = await makeHome();
    await keepHistory(home);
    await stageFile(
      home,
      'fixture/origin.jsonl',
      lines([
        userPrompt('origin', 0),
        reply('origin', 1, 'origin-user-0', [
          { type: 'tool_use', id: 'toolu_origin_z', name: 'Task', input: { description: 'Synthetic task' } },
        ]),
        {
          type: 'user',
          timestamp: at(2),
          uuid: 'origin-result-2',
          parentUuid: 'origin-assistant-1',
          toolUseResult: { agentId: 'z' },
          message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_origin_z', content: 'Launched' }] },
        },
      ]),
    );
    await stageFile(home, 'fixture/fork.jsonl', lines([userPrompt('fork', 0), reply('fork', 1, 'fork-user-0')]));
    // Each parent holds a copy of three agents and their sidecars: x records origin as its parent,
    // z is origin's explicit launch, y has no other evidence.
    for (const parent of ['origin', 'fork']) {
      for (const agent of ['x', 'y', 'z']) {
        await stageFile(
          home,
          `fixture/${parent}/subagents/agent-${agent}.meta.json`,
          JSON.stringify({ agentType: 'Explore' }),
        );
        await stageFile(
          home,
          `fixture/${parent}/subagents/agent-${agent}.jsonl`,
          lines([
            reply(`agent-${agent}`, 5, null, [], {
              isSidechain: true,
              ...(agent === 'x' ? { sessionId: 'origin' } : {}),
            }),
          ]),
        );
      }
    }
    const result = await runCollection(home);
    expect(rowFor(result.rows, 'agent-x').source?.parentSourceSessionId).toBe('origin');
    expect(rowFor(result.rows, 'agent-z').source?.parentSourceSessionId).toBe('origin');
    // Two parents' sidecars and nothing else: ambiguous, so no parent is added.
    expect(rowFor(result.rows, 'agent-y').source?.parentSourceSessionId).toBeUndefined();
    expect(result.warnings).toEqual([
      expect.objectContaining({ affectedSessions: 1, operation: 'claude.lineage-conflict' }),
    ]);
  });

  test('a sidecar under a second session withdraws the parent a launch result gave a child that records none', async () => {
    // Session `holder` holds a Task launch and its result naming agent c; session `copy` holds the same
    // launch without its result. Agent c's own transcript records no parent.
    const stage = async (sidecar: boolean) => {
      const home = await makeHome();
      await keepHistory(home);
      const launchCall = {
        type: 'tool_use',
        id: 'toolu_shared',
        name: 'Task',
        input: { description: 'Synthetic task' },
      };
      await stageFile(
        home,
        'fixture/holder.jsonl',
        lines([
          userPrompt('holder', 0),
          reply('holder', 1, 'holder-user-0', [launchCall]),
          {
            type: 'user',
            timestamp: at(2),
            uuid: 'holder-result-2',
            parentUuid: 'holder-assistant-1',
            toolUseResult: { agentId: 'c' },
            message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_shared', content: 'Launched' }] },
          },
        ]),
      );
      await stageFile(
        home,
        'fixture/copy.jsonl',
        lines([userPrompt('copy', 0), reply('copy', 1, 'copy-user-0', [launchCall])]),
      );
      await stageFile(
        home,
        'fixture/holder/subagents/agent-c.jsonl',
        lines([reply('agent-c', 5, null, [], { isSidechain: true })]),
      );
      if (sidecar) {
        // The sidecar names agent c by the launch's `toolUseId`, so `copy` declares it too.
        await stageFile(
          home,
          'fixture/copy/subagents/agent-c.meta.json',
          JSON.stringify({ agentType: 'Explore', toolUseId: 'toolu_shared' }),
        );
      }
      return runCollection(home);
    };

    const without = await stage(false);
    expect(rowFor(without.rows, 'agent-c').source?.parentSourceSessionId).toBe('holder');
    // `copy`'s launch lost its result, so its capture is partial.
    expect(without.warnings.map(({ affectedSessions, operation }) => ({ affectedSessions, operation }))).toEqual([
      { affectedSessions: 1, operation: 'claude.lineage-partial' },
    ]);

    const withSidecar = await stage(true);
    // Both sessions now declare agent c (holder by its result, copy by the sidecar), so it gets no parent and the
    // conflict counts it; copy's launch is named, so its capture is no longer partial.
    expect(rowFor(withSidecar.rows, 'agent-c').source?.parentSourceSessionId).toBeUndefined();
    expect(withSidecar.warnings.map(({ affectedSessions, operation }) => ({ affectedSessions, operation }))).toEqual([
      { affectedSessions: 1, operation: 'claude.lineage-conflict' },
    ]);
  });

  test('sidecar-named children count toward the 512-child bound and can leave a launched child without its parent', async () => {
    // A Workflow run whose result names `run-1`, with 512 agent sidecars and no agent transcript, then a
    // Task launch whose result names agent e. Agent e's own transcript records no parent.
    const stage = async (sidecars: number) => {
      const home = await makeHome();
      await keepHistory(home);
      await stageFile(
        home,
        'fixture/crowded.jsonl',
        lines([
          userPrompt('crowded', 0),
          reply('crowded', 1, 'crowded-user-0', [
            { type: 'tool_use', id: 'toolu_run', name: 'Workflow', input: { name: 'synthetic' } },
          ]),
          {
            type: 'user',
            timestamp: at(2),
            uuid: 'crowded-result-2',
            parentUuid: 'crowded-assistant-1',
            toolUseResult: { runId: 'run-1' },
            message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_run', content: 'Started' }] },
          },
          reply('crowded', 3, 'crowded-result-2', [
            { type: 'tool_use', id: 'toolu_e', name: 'Task', input: { description: 'Synthetic task' } },
          ]),
          {
            type: 'user',
            timestamp: at(4),
            uuid: 'crowded-result-4',
            parentUuid: 'crowded-assistant-3',
            toolUseResult: { agentId: 'e' },
            message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_e', content: 'Launched' }] },
          },
        ]),
      );
      for (let index = 0; index < sidecars; index += 1) {
        await stageFile(
          home,
          `fixture/crowded/subagents/workflows/run-1/agent-w${String(index).padStart(3, '0')}.meta.json`,
          JSON.stringify({ agentType: 'Explore' }),
        );
      }
      await stageFile(
        home,
        'fixture/crowded/subagents/agent-e.jsonl',
        lines([reply('agent-e', 6, null, [], { isSidechain: true })]),
      );
      return runCollection(home);
    };

    const without = await stage(0);
    expect(rowFor(without.rows, 'agent-e').source?.parentSourceSessionId).toBe('crowded');

    // The 512 run agents come first and fill the bound: agent e is no retained child, so it gets no parent; the
    // parent is partial (child budget) and the 512 agents with no transcript are unresolved.
    const crowded = await stage(512);
    expect(rowFor(crowded.rows, 'agent-e').source?.parentSourceSessionId).toBeUndefined();
    expect(crowded.warnings.map(({ affectedSessions, operation }) => ({ affectedSessions, operation }))).toEqual([
      { affectedSessions: 1, operation: 'claude.lineage-partial' },
      { affectedSessions: 512, operation: 'claude.lineage-unresolved' },
    ]);
  });

  test('a sidecar collection cannot read leaves its parent partial, never usage', async () => {
    const home = await makeHome();
    await keepHistory(home);
    await stageFile(
      home,
      'fixture/unread-sidecars.jsonl',
      lines([userPrompt('unread-sidecars', 0), reply('unread-sidecars', 1, 'unread-sidecars-user-0')]),
    );
    // One sidecar is JSON but not an object, the other is torn.
    await stageFile(home, 'fixture/unread-sidecars/subagents/agent-s1.meta.json', '[1,2]');
    await stageFile(home, 'fixture/unread-sidecars/subagents/agent-s2.meta.json', '{"agentType":');
    const result = await runCollection(home);
    // Changed by packet A (before: complete, no warning): a child may hide behind an unread sidecar.
    expect(result.launchEvidence).toEqual([{ complete: false, edges: [], parentSourceSessionId: 'unread-sidecars' }]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ affectedSessions: 1, operation: 'claude.lineage-partial' }),
    ]);
    expect(usageTotals(rowFor(result.rows, 'unread-sidecars'))).toEqual({
      calls: 1,
      costApprox: 0.000_236_4,
      tokCr: 3,
      tokCw: 2,
      tokIn: 41,
      tokOut: 7,
      turns: 1,
    });
  });

  test('sidecars past the budget leave their parent partial and name children absent from history', async () => {
    const home = await makeHome();
    await keepHistory(home);
    await stageFile(
      home,
      'fixture/many-sidecars.jsonl',
      lines([userPrompt('many-sidecars', 0), reply('many-sidecars', 1, 'many-sidecars-user-0')]),
    );
    // One sidecar past the budget of 512; no agent transcript is on disk.
    for (let index = 0; index < 513; index += 1) {
      await stageFile(
        home,
        `fixture/many-sidecars/subagents/agent-s${String(index).padStart(3, '0')}.meta.json`,
        JSON.stringify({ agentType: 'Explore' }),
      );
    }
    const result = await runCollection(home);
    // Changed by packet A (before: complete, no warning).
    expect(result.launchEvidence).toEqual([{ complete: false, edges: [], parentSourceSessionId: 'many-sidecars' }]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ affectedSessions: 1, operation: 'claude.lineage-partial' }),
      expect.objectContaining({ affectedSessions: 512, operation: 'claude.lineage-unresolved' }),
    ]);
    expect(usageTotals(rowFor(result.rows, 'many-sidecars'))).toEqual({
      calls: 1,
      costApprox: 0.000_236_4,
      tokCr: 3,
      tokCw: 2,
      tokIn: 41,
      tokOut: 7,
      turns: 1,
    });
  });

  test('the copy rule reads the same key from a parse as from the row a cache hit holds', async () => {
    const home = await makeHome();
    await keepHistory(home);
    await stageFile(home, 'fixture/keyed.jsonl', lines([userPrompt('keyed', 0), reply('keyed', 1, 'keyed-user-0')]));
    const reading = await run(
      readClaudeSessionFile(path.join(home, '.claude', 'projects', 'fixture', 'keyed.jsonl'), {
        resolveRepository: () => null,
      }),
      home,
    );
    const row = rowFor((await runCollection(home)).rows, 'keyed');
    expect(reading.usage).toEqual({ endedAtMs: Date.parse(at(1)), tokens: 53 });
    expect(claudeRowCopyUsage(row)).toEqual(reading.usage);
  });

  test('fixture 5: a root transcript whose first entrypoint declares its launch mode', async () => {
    const home = await makeHome();
    await keepHistory(home);
    await stageFile(
      home,
      'fixture/exec-root.jsonl',
      lines([
        { type: 'mode', mode: 'normal', entrypoint: 'sdk-cli', sessionId: 'exec-root' },
        userPrompt('exec-root', 0, { entrypoint: 'sdk-cli' }),
        reply('exec-root', 1, 'exec-root-user-0', [], { entrypoint: 'cli' }),
      ]),
    );
    const row = rowFor((await runCollection(home)).rows, 'exec-root');
    expect(row.source?.launchMode).toBe('exec');
    expect(usageTotals(row)).toEqual({
      calls: 1,
      costApprox: 0.000_236_4,
      tokCr: 3,
      tokCw: 2,
      tokIn: 41,
      tokOut: 7,
      turns: 1,
    });
    expect((await analyzeAgainstReport(home, row, 'exec-root')).status).toBe('matches-report');
  });
});
