import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { readOpenCodeSessionAnalysis } from '@ai-usage/local-machine/opencode-session-analysis';
import {
  buildOpenCodeProjectionSummary,
  decodeOpenCodeMessageRow,
  decodeOpenCodeSkillPart,
  isOpenCodeForeignUsageProvider,
  openCodeParentKind,
  partitionOpenCodeUsageFacts,
} from '@ai-usage/local-machine/opencode-session-facts';
import { seedHarnessHome } from '@ai-usage/local-machine/testing/harness-home';
import {
  createOpenCodeV2Database,
  insertV2Message,
  insertV2Session,
  seedOpenCodeV2Scenario,
  v2AssistantData,
} from '@ai-usage/local-machine/testing/opencode-v2-database';
import { serializeUsageRow } from '@ai-usage/report-core/report-data';
import { parseSessionDetail, sessionProjectionFactsForSerializedRow } from '@ai-usage/report-core/session-detail';
import { Effect } from 'effect';
import { collectOpenCodeResult } from './collectors/opencode';

const temporaryHomes: string[] = [];

afterEach(async () => {
  for (const home of temporaryHomes.splice(0)) {
    await rm(home, { force: true, recursive: true });
  }
});

describe('OpenCode session facts', () => {
  test('owns token, model, cost, interval, and parent semantics', () => {
    const first = decodeOpenCodeMessageRow({
      cost: 1.25,
      id: 'assistant-1',
      modelID: 'gpt-5',
      parentID: 'human-1',
      providerID: 'openai',
      role: 'assistant',
      time: { completed: 200, created: 100 },
      tokens: { cache: { read: 4, write: 2 }, input: 10, output: 5, reasoning: 3 },
      variant: 'high',
    });
    const second = decodeOpenCodeMessageRow({
      cost: null,
      id: 'assistant-2',
      modelID: 'claude-sonnet-4-6',
      parentID: 'internal-1',
      providerID: 'anthropic',
      role: 'assistant',
      time: { created: 150 },
      tokens: { cache: { read: 1, write: 0 }, input: 7, output: 2, reasoning: 1 },
    });
    if (first.kind !== 'fact' || second.kind !== 'fact') {
      throw new Error('Expected valid OpenCode facts');
    }

    const summary = buildOpenCodeProjectionSummary([second.value, first.value]);

    expect(first.value.tokens).toEqual({ cacheRead: 4, cacheWrite: 2, input: 10, output: 8, total: 24 });
    expect(summary).toMatchObject({
      calls: 2,
      durationMs: 100,
      models: ['anthropic/claude-sonnet-4-6', 'openai/gpt-5'],
      partial: true,
      reportedCost: 1.25,
      reportedCostKnown: false,
      tokens: { cacheRead: 5, cacheWrite: 2, input: 17, output: 11, total: 35 },
    });
    expect(
      summary?.modelSegments.map(({ model, tokCr, tokCw, tokIn, tokOut }) => ({
        model,
        tokCr,
        tokCw,
        tokIn,
        tokOut,
      })),
    ).toEqual([
      { model: 'anthropic/claude-sonnet-4-6', tokCr: 1, tokCw: 0, tokIn: 7, tokOut: 3 },
      { model: 'openai/gpt-5', tokCr: 4, tokCw: 2, tokIn: 10, tokOut: 8 },
    ]);
    const users = new Set(['human-1', 'internal-1']);
    expect(openCodeParentKind('human-1', users, new Set(['human-1']))).toBe('human');
    expect(openCodeParentKind('internal-1', users, new Set(['human-1']))).toBe('internal');
    expect(openCodeParentKind('missing', users, new Set(['human-1']))).toBe('unresolved');
  });

  test('decodes the session_v2 message shape: object model with variant, role supplied by the row type', () => {
    const decoded = decodeOpenCodeMessageRow({
      agent: 'build',
      cost: 0,
      finish: 'tool-calls',
      model: { id: 'gpt-6.1-sol', providerID: 'openai', variant: 'implementation' },
      role: 'assistant',
      time: { completed: 1_793_000_060_000, created: 1_793_000_000_000 },
      tokens: { cache: { read: 30, write: 4 }, input: 100, output: 20, reasoning: 5 },
    });

    expect(decoded).toEqual({
      kind: 'fact',
      value: {
        completedMs: 1_793_000_060_000,
        cost: 0,
        createdMs: 1_793_000_000_000,
        effort: 'implementation',
        id: null,
        model: 'openai/gpt-6.1-sol',
        modelId: 'gpt-6.1-sol',
        parentId: null,
        providerId: 'openai',
        reportedCostKnown: true,
        tokens: { cacheRead: 30, cacheWrite: 4, input: 100, output: 25, total: 159 },
      },
    });
    expect(
      decodeOpenCodeMessageRow({
        model: { id: 'opus', providerID: 'claude-agent' },
        role: 'assistant',
        tokens: { input: 1, output: 1 },
      }),
    ).toMatchObject({ kind: 'fact', value: { effort: null, model: 'claude-agent/opus', providerId: 'claude-agent' } });
  });

  test('decodes a session_v2 skill tool item embedded in message content', () => {
    const observation = decodeOpenCodeSkillPart({
      data: {
        id: 'call_skill_v2',
        name: 'skill',
        state: {
          input: { id: 'skill-id', name: 'fixture-skill' },
          metadata: { dir: '/work/fixture/.agents/skills/fixture-skill', name: 'fixture-skill' },
          status: 'error',
        },
        time: { completed: 1_793_000_013_000, created: 1_793_000_012_000 },
        type: 'tool',
      },
      projectPath: '/work/fixture',
      session_id: 'v2-session',
      time_created: 1_793_000_010_000,
    });

    expect(observation).toMatchObject({
      harnessKey: 'opencode',
      observationKey: 'call_skill_v2',
      observedAt: '2026-10-26T07:33:32.000Z',
      resolvedPath: '/work/fixture/.agents/skills/fixture-skill',
      sessionId: 'v2-session',
      skillName: 'fixture-skill',
      success: false,
      tier: 'declared',
    });
    expect(
      decodeOpenCodeSkillPart({ data: { id: 'call_read', name: 'read', type: 'tool' }, session_id: 's' }),
    ).toBeNull();
  });

  test('rejects invalid and overflowing metrics without producing NaN', () => {
    expect(decodeOpenCodeMessageRow({ role: 'assistant', tokens: { input: Number.NaN } })).toEqual({
      kind: 'invalid',
    });
    const overflow = decodeOpenCodeMessageRow({
      role: 'assistant',
      tokens: { input: Number.MAX_SAFE_INTEGER, output: 1 },
    });
    expect(overflow).toEqual({ kind: 'invalid' });
  });

  test('ignores assistant messages without an object token payload', () => {
    expect(decodeOpenCodeMessageRow({ role: 'assistant' })).toEqual({ kind: 'ignored' });
    expect(decodeOpenCodeMessageRow({ role: 'assistant', tokens: null })).toEqual({ kind: 'ignored' });
  });

  test('keeps report and detail projection facts identical for a real database', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ai-usage-opencode-facts-'));
    temporaryHomes.push(home);
    const fixture = await seedHarnessHome(home, { harnesses: ['opencode'] });
    const storage = createLocalHistoryStorage(home);
    const run = <A, E>(effect: Effect.Effect<A, E, LocalHistoryStorage>): Promise<A> =>
      Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, storage)));

    const collection = await run(collectOpenCodeResult);
    const analysis = await run(readOpenCodeSessionAnalysis(fixture.ids.opencode));
    const reportRow = collection.rows.find((row) => row.source?.sourceSessionId === fixture.ids.opencode);
    if (!(reportRow && analysis)) {
      throw new Error('Expected matching OpenCode report and detail rows');
    }
    const { projectPath: _projectPath, source: _source, ...rowWithoutSource } = reportRow;
    const reportProjection = sessionProjectionFactsForSerializedRow(serializeUsageRow(rowWithoutSource));
    const expectedProjection = {
      calls: 3,
      durationMs: 90_000,
      modelSegments: [
        {
          model: 'anthropic/claude-sonnet-4-6',
          tokens: { cacheRead: 6, cacheWrite: 1, input: 30, output: 10, total: 47 },
        },
        {
          model: 'openai/gpt-5',
          tokens: { cacheRead: 23, cacheWrite: 4, input: 60, output: 18, total: 105 },
        },
      ],
      partial: true,
      tokens: { cacheRead: 29, cacheWrite: 5, input: 90, output: 28, total: 152 },
      tools: 1,
      turns: 1,
    };

    expect(reportProjection).toEqual(expectedProjection);
    expect(analysis.projection).toEqual(expectedProjection);
    expect(analysis.detail.turns.map(({ model, promptIds }) => ({ model, promptIds }))).toEqual([
      { model: 'openai/gpt-5', promptIds: ['opencode-user-part'] },
      { model: 'anthropic/claude-sonnet-4-6', promptIds: [] },
      { model: 'openai/gpt-5', promptIds: [] },
    ]);
    expect(analysis.detail.turnsStatus).toBe('partial');
  });

  test('keeps report and detail projection facts identical across the session_v2 and legacy schemas', async () => {
    const home = await mkdtemp(join(tmpdir(), 'opencode-v2-parity-'));
    temporaryHomes.push(home);
    const scenario = await seedOpenCodeV2Scenario(home);
    const storage = createLocalHistoryStorage(home);
    const run = <A, E>(effect: Effect.Effect<A, E, LocalHistoryStorage>): Promise<A> =>
      Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, storage)));

    const collection = await run(collectOpenCodeResult);
    expect(collection.retiredSourceSessionIds).toEqual([scenario.ids.claudeAgentOnly]);
    for (const sourceSessionId of Object.values(scenario.ids)) {
      const analysis = await run(readOpenCodeSessionAnalysis(sourceSessionId));
      const reportRow = collection.rows.find((row) => row.source?.sourceSessionId === sourceSessionId);
      if (sourceSessionId === scenario.ids.claudeAgentOnly) {
        // No OpenCode usage on either side: nothing to reconcile.
        expect(reportRow).toBeUndefined();
        expect(analysis).toBeNull();
        continue;
      }
      if (!(reportRow && analysis)) {
        throw new Error(`Expected matching OpenCode report and detail rows for ${sourceSessionId}`);
      }
      const { projectPath: _projectPath, source: _source, ...rowWithoutSource } = reportRow;
      expect(sessionProjectionFactsForSerializedRow(serializeUsageRow(rowWithoutSource))).toEqual(analysis.projection);
    }
    const v2Content = await run(readOpenCodeSessionAnalysis(scenario.ids.v2Content));
    expect(v2Content?.projection).toEqual({
      calls: 3,
      durationMs: 71_000,
      modelSegments: [
        { model: 'openai/gpt-6.1-sol', tokens: { cacheRead: 20, cacheWrite: 4, input: 56, output: 17, total: 97 } },
      ],
      partial: false,
      tokens: { cacheRead: 20, cacheWrite: 4, input: 56, output: 17, total: 97 },
      tools: 3,
      turns: 1,
    });
    // The mixed session projects the owned turn only, on both sides, and says so.
    const mixed = await run(readOpenCodeSessionAnalysis(scenario.ids.mixed));
    expect(mixed?.projection).toEqual({
      calls: 1,
      durationMs: 3000,
      modelSegments: [
        { model: 'openai/gpt-5.5', tokens: { cacheRead: 0, cacheWrite: 0, input: 12, output: 3, total: 15 } },
      ],
      partial: true,
      tokens: { cacheRead: 0, cacheWrite: 0, input: 12, output: 3, total: 15 },
      tools: 1,
      turns: 2,
    });
  });

  test('collects the same launches as the detail and serves them from the cache', async () => {
    const home = await mkdtemp(join(tmpdir(), 'opencode-launches-'));
    temporaryHomes.push(home);
    const { ids, databasePath, times } = await seedOpenCodeV2Scenario(home);
    const at = times.v2ContentStartMs;
    const launch = (id: string, offset: number, child: string | null) => ({
      id,
      name: 'subagent',
      state: { input: { agent: 'explore' }, metadata: child === null ? {} : { sessionID: child }, status: 'completed' },
      time: { created: at + offset },
      type: 'tool',
    });
    const database = new Database(databasePath);
    try {
      for (const [id, parentId] of [
        ['child-one', ids.v2Content],
        ['child-two', ids.v2Content],
        ['child-unlaunched', ids.v2Only],
      ] as const) {
        insertV2Session(database, { directory: '/work/fixture', id, parentId, title: id }, at);
      }
      insertV2Message(
        database,
        {
          data: v2AssistantData(
            { id: 'gpt-6.1-sol', providerID: 'openai' },
            { input: 1, output: 1 },
            { completed: at + 200_000, created: at + 120_000 },
            [
              launch('call-one', 121_000, 'child-one'),
              launch('call-two', 122_000, 'child-two'),
              launch('call-one-again', 123_000, 'child-one'),
            ],
          ),
          id: 'v2-assistant-launches',
          seq: 9,
          sessionId: ids.v2Content,
          type: 'assistant',
        },
        at + 120_000,
      );
    } finally {
      database.close();
    }
    const storage = createLocalHistoryStorage(home);
    const run = <A, E>(effect: Effect.Effect<A, E, LocalHistoryStorage>): Promise<A> =>
      Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, storage)));

    const cold = await run(collectOpenCodeResult);
    const warm = await run(collectOpenCodeResult);
    const analysis = await run(readOpenCodeSessionAnalysis(ids.v2Content));

    const evidence = new Map(cold.launchEvidence.map((entry) => [entry.parentSourceSessionId, entry]));
    const launching = evidence.get(ids.v2Content);
    expect(launching?.complete).toBe(true);
    expect(
      launching?.edges.map(({ childSourceSessionId, kind, launchKey }) => [launchKey, kind, childSourceSessionId]),
    ).toEqual([
      ['call-one', 'spawn', 'child-one'],
      ['call-two', 'spawn', 'child-two'],
      ['call-one-again', 'message', 'child-one'],
    ]);
    expect(launching?.edges.map((edge) => edge.occurredAt)).toEqual(
      analysis?.detail.interactions.map((interaction) => interaction.at) ?? [],
    );
    // A listed child whose launch was not found: the capture says so instead of claiming there was none.
    expect(evidence.get(ids.v2Only)).toEqual({ complete: false, edges: [], parentSourceSessionId: ids.v2Only });
    expect(warm.launchEvidence).toEqual(cold.launchEvidence);
  });

  test('counts v2 compaction calls once in both projections without inventing prompts or tools', async () => {
    const home = await mkdtemp(join(tmpdir(), 'opencode-compaction-'));
    temporaryHomes.push(home);
    const { databasePath, ids, times } = await seedOpenCodeV2Scenario(home);
    const database = new Database(databasePath);
    const compact = (id: string, seq: number, data: object) => {
      const at = times.sharedStartMs + seq * 1000;
      insertV2Message(
        database,
        {
          data: JSON.stringify({ status: 'completed', summary: 'summary', time: { created: at }, ...data }),
          id,
          seq,
          sessionId: ids.shared,
          type: 'compaction',
        },
        at,
      );
    };
    try {
      // The legacy assistant already owns this id, including the original completion time.
      database.exec("UPDATE session_message SET type = 'compaction' WHERE id = 'shared-migrated'");
      compact('summary', 17, {
        content: [{ id: 'not-a-tool', name: 'skill', type: 'tool' }],
        cost: 0.25,
        model: { id: 'gpt-5', providerID: 'openai', variant: 'low' },
        tokens: { cache: { read: 30, write: 5 }, input: 11, output: 3, reasoning: 2 },
      });
      compact('foreign', 18, {
        cost: 1,
        model: { id: 'opus', providerID: 'claude-agent' },
        tokens: { input: 29, output: 1 },
      });
      compact('marker', 19, { recent: 'previous' });
      compact('no-tokens', 20, { tokens: null });
      compact('invalid-counter', 21, { tokens: { output: -1 } });
    } finally {
      database.close();
    }
    const storage = createLocalHistoryStorage(home);
    const run = <A, E>(effect: Effect.Effect<A, E, LocalHistoryStorage>): Promise<A> =>
      Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, storage)));
    const collection = await run(collectOpenCodeResult);
    const row = collection.rows.find((candidate) => candidate.source?.sourceSessionId === ids.shared);
    // The scenario already contains one malformed assistant.
    expect(collection.warnings).toMatchObject([{ operation: 'metricValidation', rejectedRecords: 2 }]);
    const analysis = await run(readOpenCodeSessionAnalysis(ids.shared));
    if (!(row && analysis)) {
      throw new Error('Expected matching report and detail for the migrated session');
    }
    const { projectPath: _projectPath, source: _source, ...rowWithoutSource } = row;
    expect(sessionProjectionFactsForSerializedRow(serializeUsageRow(rowWithoutSource))).toEqual(analysis.projection);
    expect(analysis.projection).toMatchObject({
      calls: 3,
      durationMs: 10_000,
      partial: true,
      tokens: { cacheRead: 30, cacheWrite: 5, input: 161, output: 20, total: 216 },
      tools: 3,
      turns: 2,
    });
    expect(row.models).toEqual(['openai/gpt-5.3-codex', 'openai/gpt-5']);
    expect(collection.observations.filter((item) => item.sessionId === ids.shared)).toEqual([]);
    expect(parseSessionDetail(analysis.detail)).toEqual(analysis.detail);
    // The transcript keeps the foreign call, but excludes both tokenless markers.
    expect(analysis.detail.endedAt).toBe(new Date(times.sharedStartMs + 18_000).toISOString());
    expect(analysis.detail.turns).toHaveLength(2);
    expect(analysis.detail.turns[1]).toMatchObject({
      calls: 3,
      cost: 1.25,
      promptIds: ['shared-legacy-user-part'],
      tokens: { total: 136 },
      tools: 1,
    });
    expect(analysis.detail.phases.at(-2)).toMatchObject({
      cost: 0.25,
      effort: 'low',
      model: 'openai/gpt-5',
      tokens: { total: 51 },
    });
  });

  test('invalid compaction objects do not consume the message budget and explicit zero counts as a call', async () => {
    const home = await mkdtemp(join(tmpdir(), 'opencode-zero-'));
    temporaryHomes.push(home);
    const database = await createOpenCodeV2Database(home, { legacy: false });
    const sessionId = 'session';
    const at = Date.parse('2026-11-01T09:00:00Z');
    try {
      insertV2Session(database, { directory: '/work/fixture', id: sessionId, title: null }, at);
      // Enough malformed objects to exhaust a detail read if the filter ran after LIMIT.
      database
        .prepare(`
        WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n < 2048)
        INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
        SELECT 'empty-' || n, ?, 'compaction', n, ?, ?, '{"tokens":{}}' FROM rows
      `)
        .run(sessionId, at, at);
      insertV2Message(
        database,
        {
          data: JSON.stringify({ model: { id: 'gpt-5', providerID: 'openai' }, tokens: { cache: { read: 0 } } }),
          id: 'zero',
          seq: 2049,
          sessionId,
          type: 'compaction',
        },
        at + 1000,
      );
    } finally {
      database.close();
    }
    const storage = createLocalHistoryStorage(home);
    const run = <A, E>(effect: Effect.Effect<A, E, LocalHistoryStorage>): Promise<A> =>
      Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, storage)));
    const analysis = await run(readOpenCodeSessionAnalysis(sessionId));
    expect(analysis?.projection).toMatchObject({ calls: 1, tokens: { total: 0 }, turns: 0 });
    const collection = await run(collectOpenCodeResult);
    expect(collection.rows).toMatchObject([
      { calls: 1, model: 'openai/gpt-5', tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 0, turns: 0 },
    ]);
    expect(collection.warnings).toMatchObject([{ operation: 'metricValidation', rejectedRecords: 2048 }]);
  });

  test('partitions facts between OpenCode and the harness that executed the model call', () => {
    const fact = (providerId: string, id: string) => {
      const decoded = decodeOpenCodeMessageRow({
        id,
        model: { id: providerId === 'claude-agent' ? 'opus' : 'gpt-5.5', providerID: providerId },
        role: 'assistant',
        tokens: { input: 1, output: 1 },
      });
      if (decoded.kind !== 'fact') {
        throw new Error(`Expected a fact for ${providerId}`);
      }
      return decoded.value;
    };
    const claude = fact('claude-agent', 'claude');
    const openai = fact('openai', 'openai');

    expect(isOpenCodeForeignUsageProvider('claude-agent')).toBe(true);
    expect(isOpenCodeForeignUsageProvider('anthropic')).toBe(false);
    expect(partitionOpenCodeUsageFacts([claude, openai, claude])).toEqual({
      foreign: [claude, claude],
      owned: [openai],
    });
    expect(partitionOpenCodeUsageFacts([])).toEqual({ foreign: [], owned: [] });
  });
});
