import { appendFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { codexDirectory, jsonLines } from './histories';
import type { CollectedMachine } from './machine';

/** What the operator and his clients do while the application runs: a Session that gets a pull request, and a question. */

const P1_SESSION_ID = 'claude-work-thread-p1';
/** Nothing names this Session, so the engine gives it the beginning of its id. */
export const P1_SESSION_LABEL = 'claude claude-w';
export const P1_TASK_TITLE = 'Personal task identity stays stable';
export const P1_PR_KEY = 'github.com/fixture/project#78';
export const P1_QUESTION = 'Which analysis direction should we retain?';

export const p1Histories = (machine: CollectedMachine) => {
  const claude = path.join(machine.home, '.claude/projects/-work-fixture', `${P1_SESSION_ID}.jsonl`);
  const codex = path.join(codexDirectory(machine.home), 'rollout-2026-07-02T09-00-00-codex-root-025.jsonl');
  const common = { cwd: machine.repository, sessionId: P1_SESSION_ID };
  const assistant = (timestamp: string) => ({
    ...common,
    type: 'assistant',
    timestamp,
    uuid: `assistant-${timestamp}`,
    requestId: `request-${timestamp}`,
    message: {
      id: `message-${timestamp}`,
      role: 'assistant',
      model: 'claude-sonnet-4-6',
      content: [{ type: 'text', text: 'The analysis is available.' }],
      usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  });
  return {
    codex,
    async seedSession() {
      await writeFile(
        claude,
        jsonLines(
          {
            ...common,
            type: 'user',
            timestamp: '2026-07-03T11:30:00.000Z',
            uuid: 'p1-user',
            message: { role: 'user', content: 'Investigate the task identity fixture' },
          },
          assistant('2026-07-03T11:31:00.000Z'),
        ),
        { mode: 0o600 },
      );
    },
    async discoverPullRequest() {
      const url = 'https://github.com/fixture/project/pull/78';
      await appendFile(
        claude,
        jsonLines(
          {
            ...common,
            type: 'pr-link',
            timestamp: '2026-07-03T11:32:00.000Z',
            prUrl: url,
            prNumber: 78,
            prRepository: 'fixture/project',
          },
          assistant('2026-07-03T11:33:00.000Z'),
        ),
      );
      await machine.writesPullRequest({
        isDraft: false,
        number: 78,
        repository: { nameWithOwner: 'fixture/project' },
        title: 'Later discovered task pull request',
        updatedAt: '2026-07-03T11:32:00Z',
        url,
      });
    },
    async ask() {
      const options = [
        { label: 'A', description: 'Direction A' },
        { label: 'B', description: 'Direction B' },
      ];
      await appendFile(
        codex,
        jsonLines({
          type: 'response_item',
          timestamp: '2026-07-03T11:35:00.000Z',
          payload: {
            type: 'function_call',
            name: 'request_user_input',
            call_id: 'p1-request-call',
            arguments: JSON.stringify({
              questions: [{ id: 'p1-direction', header: 'Direction', question: P1_QUESTION, options }],
            }),
          },
        }),
      );
    },
    async answer() {
      await appendFile(
        codex,
        jsonLines({
          type: 'response_item',
          timestamp: '2026-07-03T11:36:00.000Z',
          payload: {
            type: 'function_call_output',
            call_id: 'p1-request-call',
            output: JSON.stringify({ answers: { 'p1-direction': { answers: ['A'] } } }),
          },
        }),
      );
    },
  };
};
