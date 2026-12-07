import { describe, expect, test } from 'bun:test';
import { Effect } from 'effect';
import { readClaudeSessionAnalysis } from './claude-session-analysis';
import { LocalHistoryError } from './errors';
import { HISTORY_SCAN_MAX_FILES } from './history-budgets';
import { LocalHistoryStorage } from './local-history';
import { TestMemoryStorage } from './testing/memory-storage';

const SESSION_ID = 'sidecar-session-1';
const PROJECT_DIRECTORY = '.claude/projects/-synthetic-project';
const SUBAGENTS = `${PROJECT_DIRECTORY}/${SESSION_ID}/subagents`;
const usage = { cache_creation_input_tokens: 5, cache_read_input_tokens: 3, input_tokens: 10, output_tokens: 2 };

// One root transcript that launches a sub-agent through `Task` (its launch result was not recorded, so
// only the sidecar's `toolUseId` links it) and a `Workflow` fan-out whose result names its run.
const transcript = [
  {
    message: { content: 'Synthetic sidecar fixture', role: 'user' },
    timestamp: '2026-07-01T08:00:00.000Z',
    type: 'user',
    uuid: 'user-1',
  },
  {
    message: {
      content: [{ id: 'toolu_task_1', input: { prompt: 'Synthetic delegated task' }, name: 'Task', type: 'tool_use' }],
      id: 'message-1',
      model: 'claude-sonnet-4-6',
      usage,
    },
    parentUuid: 'user-1',
    requestId: 'request-1',
    timestamp: '2026-07-01T08:00:01.000Z',
    type: 'assistant',
    uuid: 'assistant-1',
  },
  {
    message: {
      content: [{ id: 'toolu_workflow_1', input: { name: 'synthetic' }, name: 'Workflow', type: 'tool_use' }],
      id: 'message-2',
      model: 'claude-sonnet-4-6',
      usage,
    },
    parentUuid: 'assistant-1',
    requestId: 'request-2',
    timestamp: '2026-07-01T08:00:02.000Z',
    type: 'assistant',
    uuid: 'assistant-2',
  },
  {
    message: {
      content: [{ content: 'Synthetic workflow started', tool_use_id: 'toolu_workflow_1', type: 'tool_result' }],
      role: 'user',
    },
    parentUuid: 'assistant-2',
    timestamp: '2026-07-01T08:00:03.000Z',
    toolUseResult: { runId: 'run-1' },
    type: 'user',
    uuid: 'user-2',
  },
];

const storageWithSidecars = (): TestMemoryStorage => {
  const storage = new TestMemoryStorage();
  storage.writeText(
    `${PROJECT_DIRECTORY}/${SESSION_ID}.jsonl`,
    `${transcript.map((record) => JSON.stringify(record)).join('\n')}\n`,
  );
  storage.writeText(
    `${SUBAGENTS}/agent-a1.meta.json`,
    JSON.stringify({ agentType: 'Explore', description: 'Synthetic exploration', toolUseId: 'toolu_task_1' }),
  );
  storage.writeText(`${SUBAGENTS}/agent-a2.meta.json`, '{"agentType": "Explore", ');
  storage.writeText(
    `${SUBAGENTS}/agent-a3.meta.json`,
    JSON.stringify({ agentType: 'Explore', description: 'x'.repeat(65 * 1024) }),
  );
  storage.writeText(
    `${SUBAGENTS}/agent-bad id.meta.json`,
    JSON.stringify({ agentType: 'Explore', description: 'Synthetic unsafe id' }),
  );
  storage.writeText(
    `${SUBAGENTS}/workflows/run-1/agent-w1.meta.json`,
    JSON.stringify({ agentType: 'Reviewer', description: 'Synthetic workflow review' }),
  );
  return storage;
};

describe('readClaudeSessionAnalysis sub-agent sidecars', () => {
  test('brings readable sidecars into the detail and counts the unreadable ones in coverage', async () => {
    const analysis = await Effect.runPromise(
      readClaudeSessionAnalysis(SESSION_ID).pipe(Effect.provideService(LocalHistoryStorage, storageWithSidecars())),
    );

    expect(analysis?.detail.children).toEqual([
      {
        agentType: 'Explore',
        evidence: 'claude-agent-meta',
        label: 'Synthetic exploration',
        sourceSessionId: 'agent-a1',
        spawnTurnIndex: expect.any(Number),
      },
      {
        agentType: 'Reviewer',
        evidence: 'claude-agent-meta',
        label: 'Synthetic workflow review',
        sourceSessionId: 'agent-w1',
        spawnTurnIndex: expect.any(Number),
      },
    ]);
    // The malformed, the oversized (over 64 KiB) and the unsafe-id sidecar.
    expect(analysis?.detail.coverage.childDiscovery).toEqual({
      omittedCount: 3,
      reasons: ['child-metadata-unreadable'],
      status: 'partial',
    });
  });

  test('a session without a subagents directory reads with complete child discovery', async () => {
    const storage = new TestMemoryStorage();
    storage.writeText(
      `${PROJECT_DIRECTORY}/${SESSION_ID}.jsonl`,
      `${transcript
        .slice(0, 1)
        .map((record) => JSON.stringify(record))
        .join('\n')}\n`,
    );

    const analysis = await Effect.runPromise(
      readClaudeSessionAnalysis(SESSION_ID).pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );

    expect(analysis?.detail.children).toEqual([]);
    expect(analysis?.detail.coverage.childDiscovery.status).toBe('complete');
  });
});

describe('readClaudeSessionAnalysis transcript search', () => {
  // The search pops the last name-sorted directory first, so the transcript in
  // `-a-synthetic-project` is visited after every entry of `-z-synthetic-bulk`.
  const storageWithBulk = (bulkCount: number, sidecarCount = 0): TestMemoryStorage => {
    const storage = new TestMemoryStorage();
    storage.writeText(
      `.claude/projects/-a-synthetic-project/${SESSION_ID}.jsonl`,
      `${JSON.stringify(transcript[0])}\n`,
    );
    for (let index = 0; index < bulkCount; index += 1) {
      storage.writeText(`.claude/projects/-z-synthetic-bulk/other-session-${index}.jsonl`, '');
    }
    // Entries the collection walk never counts: per-session directories and non-transcript files.
    for (let index = 0; index < sidecarCount; index += 1) {
      storage.writeText(`.claude/projects/-z-synthetic-bulk/sidecar-${index}/tool-results/result-${index}.txt`, '');
    }
    return storage;
  };

  test('finds a transcript visited after more entries than the collection file budget', async () => {
    const analysis = await Effect.runPromise(
      readClaudeSessionAnalysis(SESSION_ID).pipe(
        Effect.provideService(LocalHistoryStorage, storageWithBulk(HISTORY_SCAN_MAX_FILES + 1)),
      ),
    );

    expect(analysis).not.toBeNull();
    expect(analysis?.detail.coverage.childDiscovery.status).toBe('complete');
  });

  test('finds a transcript visited as the last file the completeness bound allows', async () => {
    // Eight bulk transcript files, then the transcript: nine visited `.jsonl` files.
    const analysis = await Effect.runPromise(
      readClaudeSessionAnalysis(SESSION_ID, { maxVisitedFiles: 9 }).pipe(
        Effect.provideService(LocalHistoryStorage, storageWithBulk(8)),
      ),
    );

    expect(analysis).not.toBeNull();
  });

  test('counts only transcript files against the bound, as the collection walk does', async () => {
    // Sixty directories and twenty non-transcript files alone exceed the bound of nine.
    const analysis = await Effect.runPromise(
      readClaudeSessionAnalysis(SESSION_ID, { maxVisitedFiles: 9 }).pipe(
        Effect.provideService(LocalHistoryStorage, storageWithBulk(8, 20)),
      ),
    );

    expect(analysis).not.toBeNull();
  });

  test('fails typed, naming the visited-file bound, past the completeness bound', async () => {
    const failure = await Effect.runPromise(
      Effect.flip(
        readClaudeSessionAnalysis(SESSION_ID, { maxVisitedFiles: 8 }).pipe(
          Effect.provideService(LocalHistoryStorage, storageWithBulk(8, 20)),
        ),
      ),
    );

    expect(failure).toBeInstanceOf(LocalHistoryError);
    expect(failure).toMatchObject({
      operation: 'readClaudeSessionAnalysis.completenessLimit',
      path: '/home/test/.claude/projects',
    });
  });
});
