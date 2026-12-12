import { describe, expect, test } from 'bun:test';
import { Effect } from 'effect';
import {
  orderClaudeSessionCopies,
  pickClaudeSessionCopy,
  readClaudeSessionAnalysis,
  readClaudeSessionFile,
  readClaudeSidecarFingerprint,
} from './claude-session-analysis';
import { LocalHistoryError } from './errors';
import { HISTORY_SCAN_MAX_FILES } from './history-budgets';
import { LocalHistoryStorage } from './local-history';
import { TestMemoryStorage } from './testing/memory-storage';

const SESSION_ID = 'sidecar-session-1';
const SHA256_HEX = /^[0-9a-f]{64}$/;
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

describe('readClaudeSessionFile (plan 146 packet A)', () => {
  const TRANSCRIPT = `/home/test/${PROJECT_DIRECTORY}/${SESSION_ID}.jsonl`;
  const noRepository = { resolveRepository: () => null };
  const read = (storage: TestMemoryStorage, filePath = TRANSCRIPT) =>
    Effect.runPromise(
      readClaudeSessionFile(filePath, noRepository).pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );
  const fingerprint = (storage: TestMemoryStorage, filePath = TRANSCRIPT) =>
    Effect.runPromise(readClaudeSidecarFingerprint(filePath).pipe(Effect.provideService(LocalHistoryStorage, storage)));

  /** Counts transcript reads; caps the per-line bound so a fixture line can exceed it, as a 32 MiB line would. */
  class CountingStorage extends TestMemoryStorage {
    readonly lineReads: string[] = [];
    readonly textReads: string[] = [];
    readonly unlistable = new Set<string>();
    override readLines(
      filePath: string,
      visit: (line: string) => void,
      limits: { maxBytes?: number; maxLineBytes?: number } = {},
    ) {
      this.lineReads.push(filePath);
      return super.readLines(filePath, visit, { ...limits, maxLineBytes: 1024 });
    }
    override readText(filePath: string, maxBytes?: number) {
      this.textReads.push(filePath);
      return super.readText(filePath, maxBytes);
    }
    override readDir(dirPath: string) {
      return this.unlistable.has(dirPath)
        ? Effect.fail(new LocalHistoryError({ operation: 'readDir', path: dirPath, cause: new Error('unlistable') }))
        : super.readDir(dirPath);
    }
  }

  const countingStorage = (): CountingStorage => {
    const storage = new CountingStorage();
    storage.writeText(
      `${PROJECT_DIRECTORY}/${SESSION_ID}.jsonl`,
      `${transcript.map((record) => JSON.stringify(record)).join('\n')}\n`,
    );
    storage.writeText(
      `${SUBAGENTS}/agent-a1.meta.json`,
      JSON.stringify({ agentType: 'Explore', description: 'Synthetic exploration', toolUseId: 'toolu_task_1' }),
    );
    storage.writeText(
      `${SUBAGENTS}/workflows/run-1/agent-w1.meta.json`,
      JSON.stringify({ agentType: 'Reviewer', description: 'Synthetic workflow review' }),
    );
    return storage;
  };

  test('reads the transcript once and parses it with its sidecars', async () => {
    const storage = countingStorage();
    const reading = await read(storage);
    expect(storage.lineReads).toEqual([TRANSCRIPT]);
    expect(reading.parse.kind).toBe('facts');
    expect(reading.sidecars).toEqual({
      childSourceSessionIds: ['agent-a1', 'agent-w1'],
      fingerprint: expect.stringMatching(SHA256_HEX),
      unreadable: 0,
    });
    expect(reading.usage).toEqual({ endedAtMs: Date.parse('2026-07-01T08:00:03.000Z'), tokens: 40 });
    expect(reading).toMatchObject({ lines: 4, oversizedLines: 0, unparseableLines: 0 });
  });

  describe('lines the reading could not turn into records', () => {
    const stored = `${transcript.map((record) => JSON.stringify(record)).join('\n')}\n`;
    const oversizedLine = `${JSON.stringify({ type: 'user', note: 'x'.repeat(2048) })}\n`;
    const malformedLine = '{"type":"assistant",\n';
    // An assistant record whose parent is in no transcript: its activity reaches no prompt.
    const orphanLine = `${JSON.stringify({
      message: { content: 'Synthetic orphan reply', id: 'message-orphan', model: 'claude-sonnet-4-6', usage },
      parentUuid: 'missing-parent',
      requestId: 'request-orphan',
      timestamp: '2026-07-01T08:00:04.000Z',
      type: 'assistant',
      uuid: 'assistant-orphan',
    })}\n`;

    const groupingWith = async (contents: string) => {
      const storage = countingStorage();
      storage.writeText(`${PROJECT_DIRECTORY}/${SESSION_ID}.jsonl`, contents);
      const analysis = await Effect.runPromise(
        readClaudeSessionAnalysis(SESSION_ID).pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      return { grouping: analysis?.detail.coverage.grouping, reading: await read(storage) };
    };

    test('a line that is not JSON makes the rounds partial as malformed', async () => {
      const { grouping, reading } = await groupingWith(`${stored}${malformedLine}`);
      expect(reading).toMatchObject({ oversizedLines: 0, unparseableLines: 1 });
      expect(grouping).toEqual({ omittedCount: 1, reasons: ['record-malformed'], status: 'partial' });
    });

    test('a line over the per-line bound makes the rounds partial as oversized', async () => {
      const { grouping, reading } = await groupingWith(`${stored}${oversizedLine}`);
      expect(reading).toMatchObject({ oversizedLines: 1, unparseableLines: 0 });
      expect(grouping).toEqual({ omittedCount: 1, reasons: ['record-oversized'], status: 'partial' });
    });

    test('both losses name both causes and sum their lines', async () => {
      const { grouping, reading } = await groupingWith(`${stored}${oversizedLine}${malformedLine}`);
      expect(reading).toMatchObject({ lines: 5, oversizedLines: 1, unparseableLines: 1 });
      expect(grouping).toEqual({
        omittedCount: 2,
        reasons: ['record-malformed', 'record-oversized'],
        status: 'partial',
      });
    });

    test('rounds already partial keep their reason and count, and gain the cause of the loss', async () => {
      expect((await groupingWith(`${stored}${orphanLine}`)).grouping).toEqual({
        omittedCount: 1,
        reasons: ['unattributed-activity'],
        status: 'partial',
      });
      expect((await groupingWith(`${stored}${orphanLine}${malformedLine}`)).grouping).toEqual({
        omittedCount: 2,
        reasons: ['unattributed-activity', 'record-malformed'],
        status: 'partial',
      });
    });
  });

  test('fingerprints the sidecars without reading them, and the fingerprint follows every sidecar change', async () => {
    const storage = countingStorage();
    const before = await fingerprint(storage);
    expect(storage.textReads).toEqual([]);
    expect(before).toBe((await read(storage)).sidecars.fingerprint);
    storage.setMtime(`${SUBAGENTS}/agent-a1.meta.json`, 1000);
    const touched = await fingerprint(storage);
    expect(touched).not.toBe(before);
    storage.writeText(`${SUBAGENTS}/workflows/run-1/agent-w2.meta.json`, JSON.stringify({ agentType: 'Reviewer' }));
    const added = await fingerprint(storage);
    expect(new Set([before, touched, added]).size).toBe(3);
    storage.remove(`${SUBAGENTS}/workflows/run-1/agent-w2.meta.json`);
    expect(await fingerprint(storage)).toBe(touched);
  });

  test('an agent transcript and a session without sidecars have the empty fingerprint', async () => {
    const storage = countingStorage();
    const agentTranscript = `/home/test/${SUBAGENTS}/agent-a1.jsonl`;
    storage.writeText(`${SUBAGENTS}/agent-a1.jsonl`, `${JSON.stringify(transcript[1])}\n`);
    expect(await fingerprint(storage, agentTranscript)).toBe('');
    expect((await read(storage, agentTranscript)).sidecars).toEqual({
      childSourceSessionIds: [],
      fingerprint: '',
      unreadable: 0,
    });
    const bare = new TestMemoryStorage();
    bare.writeText(`${PROJECT_DIRECTORY}/${SESSION_ID}.jsonl`, `${JSON.stringify(transcript[0])}\n`);
    expect(await fingerprint(bare)).toBe('');
  });

  test('a sidecar directory that cannot be listed is counted as unreadable, never fatal', async () => {
    const storage = countingStorage();
    storage.unlistable.add(`/home/test/${SUBAGENTS}/workflows/run-1`);
    const reading = await read(storage);
    expect(reading.sidecars).toMatchObject({ childSourceSessionIds: ['agent-a1'], unreadable: 1 });
    storage.unlistable.add(`/home/test/${SUBAGENTS}`);
    const unlisted = await read(storage);
    expect(unlisted.sidecars).toMatchObject({ childSourceSessionIds: [], unreadable: 1 });
    if (unlisted.parse.kind !== 'facts') {
      throw new Error('Expected a usage session');
    }
    expect(unlisted.parse.facts.detailFacts.coverage.childDiscovery).toMatchObject({
      reasons: expect.arrayContaining(['child-metadata-unreadable']),
      status: 'partial',
    });
  });

  test('a copy that fails to read fails the detail, since it may be the more complete one', async () => {
    const storage = countingStorage();
    // Not UTF-8: the copy cannot be decoded, so its read fails.
    storage.writeBytes(`.claude/projects/-other-project/${SESSION_ID}.jsonl`, new Uint8Array([0xff, 0xfe]));
    const failure = await Effect.runPromise(
      Effect.flip(readClaudeSessionAnalysis(SESSION_ID).pipe(Effect.provideService(LocalHistoryStorage, storage))),
    );
    expect(failure).toBeInstanceOf(LocalHistoryError);
  });
});

describe('pickClaudeSessionCopy', () => {
  const copy = (filePath: string, copyUsage: { endedAtMs: number; tokens: number } | null) => ({
    filePath,
    usage: copyUsage,
  });

  test('prefers usage, then more tokens, then the later last event, then the path', () => {
    const none = copy('/a/none.jsonl', null);
    const small = copy('/b/small.jsonl', { endedAtMs: 9, tokens: 10 });
    const early = copy('/c/early.jsonl', { endedAtMs: 1, tokens: 20 });
    const late = copy('/d/late.jsonl', { endedAtMs: 2, tokens: 20 });
    const twin = copy('/a/late.jsonl', { endedAtMs: 2, tokens: 20 });
    expect(orderClaudeSessionCopies([none, small, early, late, twin])).toEqual([twin, late, early, small, none]);
    expect(pickClaudeSessionCopy([none, small])).toBe(small);
    expect(pickClaudeSessionCopy([copy('/z.jsonl', null), none])).toBe(none);
    expect(pickClaudeSessionCopy([])).toBeUndefined();
  });
});
