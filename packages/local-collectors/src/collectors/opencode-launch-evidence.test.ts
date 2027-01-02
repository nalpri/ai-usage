import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import {
  createOpenCodeV2Database,
  insertV2Message,
  insertV2Session,
  v2AssistantData,
} from '@ai-usage/local-machine/testing/opencode-v2-database';
import { Effect } from 'effect';
import { readOpenCodeLaunchEvidence } from './opencode-launch-evidence';

const AT = Date.parse('2026-11-05T09:00:00.000Z');
const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) {
    await rm(home, { force: true, recursive: true });
  }
});

interface Call {
  readonly child?: string;
  readonly id: string;
  readonly resumes?: string;
  readonly undated?: true;
}

const toolItem = ({ child, id, resumes, undated }: Call, index: number) => ({
  id,
  name: 'subagent',
  state: {
    input: { agent: 'explore', ...(resumes ? { task_id: resumes } : {}) },
    ...(child ? { metadata: { sessionID: child } } : {}),
    status: 'completed',
  },
  ...(undated ? {} : { time: { created: AT + 1000 * (index + 1) } }),
  type: 'tool',
});

/** The evidence of `calls` made by `parent`, in a database holding `sessions` (child, then its parent). */
const evidenceOf = async (
  sessions: Readonly<Record<string, string | null>>,
  calls: Readonly<Record<string, Call[]>>,
) => {
  const home = await mkdtemp(path.join(tmpdir(), 'opencode-launches-'));
  homes.push(home);
  const database = await createOpenCodeV2Database(home, { legacy: false });
  try {
    for (const [id, parentId] of Object.entries(sessions)) {
      insertV2Session(database, { directory: '/work/fixture', id, title: id, ...(parentId ? { parentId } : {}) }, AT);
    }
    for (const [sessionId, items] of Object.entries(calls)) {
      const data = v2AssistantData(
        { id: 'gpt-6.1-sol', providerID: 'openai' },
        { input: 1, output: 1 },
        { created: AT },
        items.map(toolItem),
      );
      insertV2Message(database, { data, id: `message-${sessionId}`, seq: 1, sessionId, type: 'assistant' }, AT);
    }
  } finally {
    database.close();
  }
  const read = createLocalHistoryStorage(home)
    .openDatabase(path.join(home, '.local/share/opencode/opencode.db'))
    .pipe(
      Effect.flatMap((db) =>
        readOpenCodeLaunchEvidence(
          db,
          new Set(['session_v2', 'session_message']),
          new Map(Object.entries(sessions).map(([id, parentId]) => [id, { parentId }])),
        ).pipe(Effect.ensuring(db.close)),
      ),
    );
  const evidence = await Effect.runPromise(read);
  return evidence.map(({ complete, edges, parentSourceSessionId }) => ({
    complete,
    edges: edges.map(({ childSourceSessionId, kind, launchKey }) => [launchKey, kind, childSourceSessionId]),
    parent: parentSourceSessionId,
  }));
};

describe('OpenCode launch evidence', () => {
  test('a call that asks to resume an unknown session and answers with a new one started it', async () => {
    expect(
      await evidenceOf(
        { child: 'root', root: null },
        {
          root: [
            { child: 'child', id: 'call-new', resumes: 'never-existed' },
            { child: 'child', id: 'call-resume', resumes: 'child' },
          ],
        },
      ),
    ).toEqual([
      {
        complete: true,
        edges: [
          ['call-new', 'spawn', 'child'],
          ['call-resume', 'message', 'child'],
        ],
        parent: 'root',
      },
    ]);
  });

  test('a child known only by a later message leaves the capture partial', async () => {
    expect(
      await evidenceOf({ child: 'root', root: null }, { root: [{ child: 'child', id: 'resume', resumes: 'child' }] }),
    ).toEqual([{ complete: false, edges: [['resume', 'message', 'child']], parent: 'root' }]);
  });

  test('a call without a date of its own is counted, never placed at its message', async () => {
    expect(
      await evidenceOf(
        { dated: 'root', root: null, undated: 'root' },
        {
          root: [
            { child: 'undated', id: 'call-undated', undated: true },
            { child: 'dated', id: 'call-dated' },
          ],
        },
      ),
    ).toEqual([{ complete: false, edges: [['call-dated', 'spawn', 'dated']], parent: 'root' }]);
  });

  test('a fork that copied its origin’s calls does not claim its origin’s children', async () => {
    const evidence = await evidenceOf(
      { child: 'root', fork: null, own: 'fork', root: null },
      {
        fork: [
          { child: 'child', id: 'call-copied' },
          { child: 'own', id: 'call-own' },
        ],
        root: [{ child: 'child', id: 'call-origin' }],
      },
    );
    expect(evidence.toSorted((left, right) => left.parent.localeCompare(right.parent))).toEqual([
      { complete: true, edges: [['call-own', 'spawn', 'own']], parent: 'fork' },
      { complete: true, edges: [['call-origin', 'spawn', 'child']], parent: 'root' },
    ]);
  });
});
