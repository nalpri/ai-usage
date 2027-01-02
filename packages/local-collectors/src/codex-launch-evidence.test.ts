import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseCodexLaunchCalls } from '@ai-usage/local-machine/codex-launches';
import { readCodexSessionAnalysis } from '@ai-usage/local-machine/codex-session-analysis';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { parseSessionDetail } from '@ai-usage/report-core/session-detail';
import { Effect } from 'effect';
import { collectCodexResult } from './collectors/codex';

const at = (second: number) => new Date(Date.UTC(2026, 10, 5, 9, 0, second)).toISOString();
const event = (second: number, type: string, payload: object) => ({ payload, timestamp: at(second), type });
const turn = (turnId: string) => ({ internal_chat_message_metadata_passthrough: { turn_id: turnId } });

/** One task: its start, its context, what it does, and its end when it has one. */
const task = (turnId: string, from: number, to: number | null, ...body: object[]) => [
  event(from, 'event_msg', { started_at: Date.parse(at(from)) / 1000, turn_id: turnId, type: 'task_started' }),
  event(from, 'turn_context', { model: 'gpt-5.2', turn_id: turnId }),
  ...body,
  event(from + 1, 'event_msg', {
    info: {
      total_token_usage: { cached_input_tokens: 0, input_tokens: from + 10, output_tokens: 1, total_tokens: from + 11 },
    },
    type: 'token_count',
  }),
  ...(to === null ? [] : [event(to, 'event_msg', { turn_id: turnId, type: 'task_complete' })]),
];
const call = (second: number, turnId: string, callId: string, name: string, input: object) =>
  event(second, 'response_item', {
    arguments: JSON.stringify(input),
    call_id: callId,
    name,
    namespace: 'collaboration',
    type: 'function_call',
    ...turn(turnId),
  });
const output = (second: number, callId: string, value: object | string) =>
  event(second, 'response_item', {
    call_id: callId,
    output: typeof value === 'string' ? value : JSON.stringify(value),
    type: 'function_call_output',
  });

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) {
    await rm(home, { force: true, recursive: true });
  }
});

const spawnSource = (agentPath: string | null) =>
  JSON.stringify({ subagent: { thread_spawn: { agent_path: agentPath, agent_role: null, depth: 1 } } });

/**
 * A root thread that launches by path, by thread id, unsuccessfully, and without an answer yet, then gives one child
 * more work. `silent` is a child the state database lists and no call launched.
 */
const writeHome = async (): Promise<string> => {
  const home = await mkdtemp(path.join(tmpdir(), 'codex-launches-'));
  homes.push(home);
  const directory = path.join(home, '.codex', 'sessions', '2026', '11', '05');
  await mkdir(directory, { recursive: true });
  const rollout = (id: string, lines: object[], meta: object = {}) =>
    writeFile(
      path.join(directory, `rollout-2026-11-05T09-00-00-${id}.jsonl`),
      `${[event(0, 'session_meta', { cwd: '/work/fixture', id, ...meta }), ...lines].map((line) => JSON.stringify(line)).join('\n')}\n`,
    );
  const launchReview = [
    call(2, 'turn-1', 'call-review', 'spawn_agent', { message: 'private brief', task_name: 'review' }),
    output(3, 'call-review', { task_name: '/root/review' }),
  ];
  await rollout('root', [
    ...task(
      'turn-1',
      1,
      10,
      ...launchReview,
      call(4, 'turn-1', 'call-legacy', 'spawn_agent', { agent_type: 'explorer', message: 'private brief' }),
      output(5, 'call-legacy', { agent_id: 'legacy', nickname: 'Ada' }),
      call(6, 'turn-1', 'call-refused', 'spawn_agent', { task_name: 'refused' }),
      output(7, 'call-refused', 'agent thread limit reached'),
    ),
    ...task(
      'turn-2',
      20,
      null,
      call(22, 'turn-2', 'call-followup', 'followup_task', { message: 'private brief', target: 'review' }),
      call(24, 'turn-2', 'call-pending', 'spawn_agent', { task_name: 'pending' }),
    ),
  ]);
  // The child's rollout starts with a copy of its parent's history: that launch is not its own.
  await rollout('review', [...task('turn-1', 1, 10, ...launchReview), ...task('turn-review', 30, 40)], {
    source: { subagent: { thread_spawn: { agent_path: '/root/review', parent_thread_id: 'root' } } },
    timestamp: at(30),
  });
  const state = new Database(path.join(home, '.codex', 'state_5.sqlite'));
  try {
    state.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, cwd TEXT, title TEXT, first_user_message TEXT, source TEXT,
        thread_source TEXT, model TEXT, created_at INTEGER, updated_at INTEGER
      );
      CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT);
    `);
    const thread = state.prepare(
      "INSERT INTO threads (id, cwd, source, model) VALUES (?, '/work/fixture', ?, 'gpt-5.2')",
    );
    const edge = state.prepare('INSERT INTO thread_spawn_edges VALUES (?, ?)');
    thread.run('root', 'cli');
    for (const [id, agentPath] of [
      ['review', '/root/review'],
      ['legacy', null],
      ['silent', '/root/silent'],
    ] as const) {
      thread.run(id, spawnSource(agentPath));
      edge.run('root', id);
    }
  } finally {
    state.close();
  }
  return home;
};

const run = <A, E>(home: string, effect: Effect.Effect<A, E, LocalHistoryStorage>): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))));

describe('Codex launch evidence', () => {
  test('dates each launch, names its child, and serves the same evidence from the cache', async () => {
    const home = await writeHome();

    const cold = await run(home, collectCodexResult);
    const warm = await run(home, collectCodexResult);

    const root = cold.launchEvidence.find((evidence) => evidence.parentSourceSessionId === 'root');
    expect(root?.edges.map((edge) => [edge.launchKey, edge.kind, edge.childSourceSessionId, edge.occurredAt])).toEqual([
      ['call-review', 'spawn', 'review', at(2)],
      ['call-legacy', 'spawn', 'legacy', at(4)],
      ['call-refused', 'spawn', null, at(6)],
      ['call-followup', 'message', 'review', at(22)],
      ['call-pending', 'spawn', null, at(24)],
    ]);
    // Two launches named no child and `silent` has none: the capture never claims to be the whole list.
    expect(root?.complete).toBe(false);
    expect(JSON.stringify(cold.launchEvidence)).not.toContain('private brief');
    expect(cold.launchEvidence.map((evidence) => evidence.parentSourceSessionId)).toEqual(['root']);
    expect(warm.launchEvidence).toEqual(cold.launchEvidence);
    expect(warm.rows).toEqual(cold.rows);
  });

  test('places the same launches in the rounds of the session detail', async () => {
    const home = await writeHome();

    const detail = (await run(home, readCodexSessionAnalysis('root')))?.detail;

    if (!detail) {
      throw new Error('Expected the root thread detail');
    }
    expect(parseSessionDetail(detail)).toEqual(detail);
    expect(
      detail.interactions.map((entry) => [entry.toolUseId, entry.kind, entry.childSourceSessionId, entry.turnIndex]),
    ).toEqual([
      ['call-review', 'spawn', 'review', 0],
      ['call-legacy', 'spawn', 'legacy', 0],
      ['call-refused', 'spawn', null, 0],
      ['call-followup', 'message', 'review', 1],
      ['call-pending', 'spawn', null, 1],
    ]);
    const children = new Map(detail.children.map((child) => [child.sourceSessionId, child]));
    expect(children.get('review')).toMatchObject({
      evidence: 'codex-spawn-output',
      label: 'review',
      spawnTurnIndex: 0,
    });
    expect(children.get('legacy')).toMatchObject({ agentType: 'explorer', evidence: 'codex-spawn-output' });
    expect(children.get('silent')).toMatchObject({ evidence: 'codex-thread-edge', spawnTurnIndex: null });
    expect(detail.coverage.childDiscovery).toEqual({
      omittedCount: 2,
      reasons: ['child-result-missing'],
      status: 'partial',
    });
    expect(detail.coverage.interactionAttribution).toEqual({
      omittedCount: 1,
      reasons: ['launch-not-recorded'],
      status: 'partial',
    });
  });

  test('without the state database, a child a launch names stays listed and the list is partial', async () => {
    const home = await writeHome();
    await rm(path.join(home, '.codex', 'state_5.sqlite'));

    const detail = (await run(home, readCodexSessionAnalysis('root')))?.detail;

    expect(detail?.children.map((child) => child.sourceSessionId)).toEqual(['legacy']);
    expect(detail?.coverage.childDiscovery).toMatchObject({ omittedCount: null, status: 'partial' });
    expect(detail?.coverage.childDiscovery.reasons).not.toContain('harness-no-child-evidence');
  });

  test('refuses cached launch calls of another shape', () => {
    const stored = {
      agentPath: '/root/review',
      agentType: null,
      at: at(2),
      callId: 'call-review',
      childSessionId: null,
      kind: 'spawn',
      label: 'review',
      turnId: 'turn-1',
    };
    expect(parseCodexLaunchCalls({ calls: [stored], lost: 1 })).not.toBeNull();
    expect(parseCodexLaunchCalls(undefined)).toBeNull();
    expect(parseCodexLaunchCalls({ calls: [stored], lost: -1 })).toBeNull();
    expect(parseCodexLaunchCalls({ calls: [{ ...stored, at: 'yesterday' }], lost: 0 })).toBeNull();
    expect(parseCodexLaunchCalls({ calls: [{ ...stored, kind: 'fork' }], lost: 0 })).toBeNull();
  });
});
