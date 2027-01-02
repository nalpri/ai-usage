import { mkdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  CLAUDE_DESKTOP_FIXTURE_PAIRS,
  claudeDesktopFixtureRegistry,
} from '@ai-usage/report-core/test-fixtures/claude-desktop-sessions';

/**
 * What the clients leave in the home of an operator, as an engine reads it: transcripts of Claude Code, rollouts of Codex,
 * and the list of Sessions of Claude Desktop. Nobody wrote a word of it.
 */

/** Words that the application may show in the detail of a Session alone, and others that it may show nowhere. */
export const PRIVATE_PROMPT = 'PRIVATE_DETAIL_PROMPT_SENTINEL_025';
export const PRIVATE_CREDENTIAL = 'PRIVATE_CREDENTIAL_REMOTE_SENTINEL_027';
export const DANGEROUS_URL = 'javascript:PRIVATE_DANGEROUS_URL_SENTINEL_027';

export const CLAUDE_SESSION_ID = 'claude-fixture-025';
export const CODEX_ROOT_ID = 'codex-root-025';
const CODEX_CHILD_ID = 'codex-child-025';

/** One event to a line, as both clients write them. */
export const jsonLines = (...events: readonly unknown[]): string =>
  `${events.map((event) => JSON.stringify(event)).join('\n')}\n`;

/** One Session of Claude Code with an agent of its own, and lines that no reader can use. */
export const writeClaudeHistory = async (home: string, repository: string): Promise<void> => {
  const directory = path.join(home, '.claude/projects/-work-fixture');
  const filePath = path.join(directory, `${CLAUDE_SESSION_ID}.jsonl`);
  const subagentPath = path.join(directory, 'agent-claude-fixture-027.jsonl');
  await mkdir(directory, { recursive: true });
  await writeFile(
    filePath,
    jsonLines(
      {
        type: 'user',
        timestamp: '2026-07-01T08:00:00.000Z',
        uuid: 'claude-user-1',
        cwd: repository,
        gitBranch: 'fixture/main',
        message: { role: 'user', content: PRIVATE_PROMPT },
      },
      {
        type: 'assistant',
        timestamp: '2026-07-01T08:01:00.000Z',
        uuid: 'claude-assistant-1',
        parentUuid: 'claude-user-1',
        cwd: repository,
        gitBranch: 'fixture/main',
        requestId: 'claude-request-1',
        message: {
          id: 'claude-message-1',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'tool_use', name: 'Read' }],
          usage: {
            input_tokens: 100,
            output_tokens: 20,
            cache_read_input_tokens: 30,
            cache_creation_input_tokens: 10,
          },
        },
      },
      {
        type: 'assistant',
        timestamp: '2026-07-01T08:01:00.000Z',
        uuid: 'claude-assistant-1',
        parentUuid: 'claude-user-1',
        cwd: repository,
        gitBranch: 'fixture/main',
        requestId: 'claude-request-1',
        message: {
          id: 'claude-message-1',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'tool_use', name: 'Read' }],
          usage: {
            input_tokens: 100,
            output_tokens: 20,
            cache_read_input_tokens: 30,
            cache_creation_input_tokens: 10,
          },
        },
      },
      {
        type: 'user',
        timestamp: '2026-07-01T08:01:20.000Z',
        uuid: 'claude-tool-result-1',
        parentUuid: 'claude-assistant-1',
        cwd: repository,
        gitBranch: 'fixture/main',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'fixture-tool-1', content: 'fixture result' }],
        },
      },
      {
        type: 'system',
        subtype: 'turn_duration',
        timestamp: '2026-07-01T08:01:30.000Z',
        uuid: 'claude-duration-1',
        parentUuid: 'claude-assistant-1',
        sessionId: CLAUDE_SESSION_ID,
        durationMs: 60_000,
        cwd: repository,
        gitBranch: 'fixture/main',
      },
      {
        type: 'user',
        timestamp: '2026-07-01T08:02:00.000Z',
        uuid: 'claude-user-2',
        parentUuid: 'claude-assistant-1',
        cwd: repository,
        gitBranch: 'fixture/topic',
        message: { role: 'user', content: 'Add the golden assertions' },
      },
      {
        type: 'assistant',
        timestamp: '2026-07-01T08:04:00.000Z',
        uuid: 'claude-assistant-2',
        parentUuid: 'claude-user-2',
        cwd: repository,
        gitBranch: 'fixture/topic',
        requestId: 'claude-request-2',
        message: {
          id: 'claude-message-2',
          model: 'claude-opus-4-1',
          content: [{ type: 'text', text: 'Done' }],
          usage: {
            input_tokens: 40,
            output_tokens: 15,
            cache_read_input_tokens: 5,
            cache_creation_input_tokens: 2,
          },
        },
      },
      {
        type: 'pr-link',
        timestamp: '2026-07-01T08:04:10.000Z',
        uuid: 'claude-pr-1',
        parentUuid: 'claude-assistant-2',
        cwd: repository,
        gitBranch: 'fixture/topic',
        prUrl: 'https://github.com/fixture/ai-usage/pull/27',
        prNumber: 27,
        prRepository: 'fixture/ai-usage',
      },
      { type: 'assistant', timestamp: 'invalid', message: { id: 42, usage: { input_tokens: -1 } } },
      {
        type: 'system',
        subtype: 'turn_duration',
        timestamp: '2026-07-01T08:04:20.000Z',
        parentUuid: 'missing-assistant',
        durationMs: -1,
      },
      {
        type: 'pr-link',
        timestamp: '2026-07-01T08:04:30.000Z',
        prUrl: DANGEROUS_URL,
      },
    ),
  );
  await writeFile(
    subagentPath,
    jsonLines(
      {
        type: 'user',
        timestamp: '2026-07-01T08:00:30.000Z',
        uuid: 'claude-agent-user-1',
        sessionId: CLAUDE_SESSION_ID,
        agentId: 'claude-agent-027',
        isSidechain: true,
        cwd: repository,
        gitBranch: 'fixture/main',
        message: { role: 'user', content: 'Inspect the fixture' },
      },
      {
        type: 'assistant',
        timestamp: '2026-07-01T08:00:40.000Z',
        uuid: 'claude-agent-assistant-1',
        parentUuid: 'claude-agent-user-1',
        sessionId: CLAUDE_SESSION_ID,
        agentId: 'claude-agent-027',
        isSidechain: true,
        cwd: repository,
        gitBranch: 'fixture/main',
        requestId: 'claude-agent-request-1',
        message: {
          id: 'claude-agent-message-1',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'text', text: 'Inspected' }],
          usage: { input_tokens: 5, output_tokens: 3 },
        },
      },
    ),
  );
};

/** Where Codex leaves the Sessions of July 2026. */
export const codexDirectory = (home: string): string => path.join(home, '.codex/sessions/2026/07');

const codexUsage = (input: number, cached: number, output: number) => ({
  total_tokens: input + output,
  input_tokens: input,
  cached_input_tokens: cached,
  output_tokens: output,
});

const codexSessionEvents = (
  id: string,
  start: string,
  options: { abortSecond?: boolean; child?: boolean; prompt: string; repository: string },
): readonly unknown[] => {
  const startMs = Date.parse(start);
  const turnOneStart = new Date(startMs + 10_000).toISOString();
  const turnOneEnd = new Date(startMs + 70_000).toISOString();
  const turnTwoStart = new Date(startMs + 120_000).toISOString();
  const turnTwoEnd = new Date(startMs + 180_000).toISOString();
  return [
    {
      timestamp: start,
      type: 'session_meta',
      payload: {
        id,
        cwd: options.repository,
        git: {
          branch: 'fixture/main',
          commit_hash: '0123456789abcdef0123456789abcdef01234567',
          repository_url: 'git@github.com:fixture/ai-usage.git',
        },
        ...(options.child ? { source: { subagent: { thread_spawn: { parent_thread_id: CODEX_ROOT_ID } } } } : {}),
      },
    },
    { timestamp: turnOneStart, payload: { type: 'task_started', turn_id: `${id}-turn-1` } },
    {
      timestamp: new Date(startMs + 10_010).toISOString(),
      type: 'turn_context',
      payload: { model: options.child ? 'gpt-5.6-terra' : 'gpt-5.6-sol', turn_id: `${id}-turn-1` },
    },
    {
      timestamp: new Date(startMs + 10_020).toISOString(),
      type: 'event_msg',
      payload: { type: 'user_message', message: options.prompt },
    },
    {
      timestamp: new Date(startMs + 40_000).toISOString(),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: codexUsage(80, 30, 20),
          ...(options.child ? { last_token_usage: codexUsage(80, 30, 20) } : {}),
        },
      },
    },
    {
      timestamp: new Date(startMs + 50_000).toISOString(),
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'shell',
        arguments: '{}',
        internal_chat_message_metadata_passthrough: { turn_id: `${id}-turn-1` },
      },
    },
    {
      timestamp: turnOneEnd,
      payload: { type: 'task_complete', turn_id: `${id}-turn-1`, duration_ms: 60_000 },
    },
    { timestamp: turnTwoStart, payload: { type: 'task_started', turn_id: `${id}-turn-2` } },
    {
      timestamp: new Date(startMs + 120_010).toISOString(),
      type: 'turn_context',
      payload: { model: 'gpt-5.6-terra', turn_id: `${id}-turn-2` },
    },
    {
      timestamp: new Date(startMs + 120_020).toISOString(),
      type: 'event_msg',
      payload: {
        type: 'user_message',
        message: options.child ? 'Finish the delegated task' : PRIVATE_PROMPT,
      },
    },
    {
      timestamp: new Date(startMs + 150_000).toISOString(),
      type: 'event_msg',
      payload: { type: 'token_count', info: { total_token_usage: codexUsage(120, 40, 30) } },
    },
    {
      timestamp: turnTwoEnd,
      payload: {
        ...(options.abortSecond
          ? { completed_at: Math.floor(Date.parse(turnTwoEnd) / 1000), reason: 'interrupted' }
          : {}),
        duration_ms: 60_000,
        type: options.abortSecond ? 'turn_aborted' : 'task_complete',
        turn_id: `${id}-turn-2`,
      },
    },
    ...(options.child
      ? []
      : [
          {
            timestamp: new Date(startMs + 90_000).toISOString(),
            payload: { type: 'task_started', turn_id: `${id}-open-turn` },
          },
          {
            timestamp: new Date(startMs + 90_010).toISOString(),
            type: 'turn_context',
            payload: { model: 'gpt-5.6-terra', turn_id: `${id}-open-turn` },
          },
        ]),
  ];
};

/** A Session of Codex with a child, and as many others as make `sessionCount` of them. Gives where the first one is. */
export const writeCodexHistories = async (home: string, repository: string, sessionCount: number): Promise<string> => {
  const sessionsDirectory = codexDirectory(home);
  await mkdir(sessionsDirectory, { recursive: true });
  const rootPath = path.join(sessionsDirectory, `rollout-2026-07-02T09-00-00-${CODEX_ROOT_ID}.jsonl`);
  const childPath = path.join(sessionsDirectory, `rollout-2026-07-02T09-10-00-${CODEX_CHILD_ID}.jsonl`);
  await writeFile(
    rootPath,
    jsonLines(
      ...codexSessionEvents(CODEX_ROOT_ID, '2026-07-02T09:00:00.000Z', {
        abortSecond: true,
        prompt: 'Implement fixture root',
        repository,
      }),
    ),
  );
  await writeFile(
    childPath,
    jsonLines(
      ...codexSessionEvents(CODEX_CHILD_ID, '2026-07-02T09:10:00.000Z', {
        child: true,
        prompt: 'Implement fixture child',
        repository,
      }),
    ),
  );
  for (let index = 2; index < sessionCount; index++) {
    const id = `codex-extra-025-${String(index).padStart(3, '0')}`;
    const filePath = path.join(sessionsDirectory, `${id}.jsonl`);
    await writeFile(
      filePath,
      jsonLines(
        {
          timestamp: `2026-07-03T10:${String(index % 60).padStart(2, '0')}:00.000Z`,
          type: 'session_meta',
          payload: { id, cwd: '/work/fixture-pagination' },
        },
        {
          timestamp: `2026-07-03T10:${String(index % 60).padStart(2, '0')}:01.000Z`,
          type: 'event_msg',
          payload: { type: 'token_count', info: { total_token_usage: codexUsage(10, 2, 3) } },
        },
      ),
    );
  }
  return rootPath;
};

/** What Claude Desktop knows of its Sessions, as old as they are at `now`. One of them is the one of Claude Code above. */
export const writeDesktopSessions = async (home: string, repository: string, now: Date): Promise<void> => {
  const registry = claudeDesktopFixtureRegistry({
    cliSessionIdWithTranscript: CLAUDE_SESSION_ID,
    epoch: now,
    repository,
    variant: 'representative',
  });
  const directoryOf = (pair: { readonly account: string; readonly organization: string }): string =>
    path.join(home, '.config/Claude/claude-code-sessions', pair.account, pair.organization);
  // The application has files of its own there, which are no Sessions.
  for (const [index, pair] of CLAUDE_DESKTOP_FIXTURE_PAIRS.entries()) {
    const directory = directoryOf(pair);
    await mkdir(path.join(directory, 'backlog'), { recursive: true });
    for (const [name, content] of [
      ['backlog/tasks.json', { items: [], version: 1 }],
      ['scheduled-tasks.json', { tasks: [] }],
      ['archived-sessions.idx', { archived: registry.archivedByPair[index] ?? [], v: 1 }],
      ...(index === 0 ? [['deleted_local_fixture-gone.json', { sessionId: 'gone' }] as const] : []),
    ] as const) {
      await writeFile(path.join(directory, name), JSON.stringify(content));
    }
  }
  for (const entry of registry.documents) {
    const filePath = path.join(directoryOf(entry), entry.fileName);
    await writeFile(filePath, JSON.stringify(entry.document));
    await utimes(filePath, entry.modifiedAt, entry.modifiedAt);
  }
};

/** A repository that no git made. Its `origin` is on GitHub, and the address of another remote has a credential in it. */
export const writeRepository = async (repository: string): Promise<void> => {
  const git = path.join(repository, '.git');
  await mkdir(path.join(git, 'objects'), { recursive: true });
  await mkdir(path.join(git, 'refs/heads'), { recursive: true });
  await writeFile(path.join(git, 'HEAD'), 'ref: refs/heads/fixture-main\n');
  await writeFile(
    path.join(git, 'config'),
    `[core]\n\trepositoryformatversion = 0\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:fixture/ai-usage.git\n[remote "unsafe-fixture"]\n\turl = https://fixture:${PRIVATE_CREDENTIAL}@github.com/fixture/private.git\n`,
  );
};
