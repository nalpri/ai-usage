import { expect, test } from 'bun:test';
import { createCodexLaunchObserver } from './codex-launches';
import { linkNativeLaunches, type NativeLaunch } from './native-launches';

const at = '2026-11-05T09:00:00.000Z';
const launch = (index: number, child: string | null): NativeLaunch & { turnIndex: number } => ({
  agentType: null,
  at,
  callId: `call-${index}`,
  childSourceSessionId: child,
  kind: child === null ? 'message' : 'spawn',
  label: null,
  turnIndex: 0,
});

test('a child launched past the interaction bound keeps no round instead of pointing at a missing entry', () => {
  const launches = [...Array.from({ length: 2048 }, (_, index) => launch(index, null)), launch(2048, 'late')];
  const linked = linkNativeLaunches({
    children: [
      {
        agentType: null,
        evidence: 'opencode-session-parent',
        label: null,
        sourceSessionId: 'late',
        spawnTurnIndex: null,
      },
    ],
    childrenOmitted: false,
    evidence: 'opencode-task-part',
    launches,
    rejectedLaunches: 0,
  });
  expect(linked.interactions).toHaveLength(2048);
  expect(linked.children).toMatchObject([{ evidence: 'opencode-session-parent', spawnTurnIndex: null }]);
  expect(linked.interactionAttribution.reasons).toContain('interaction-budget');
  expect(linked.interactionAttribution.reasons).toContain('launch-not-recorded');
});

test('a Codex label longer than the detail contract accepts is cut to its bound', () => {
  const observer = createCodexLaunchObserver();
  observer.visit(
    {
      arguments: JSON.stringify({ agent_type: 'r'.repeat(300), task_name: 't'.repeat(300) }),
      call_id: 'call-long',
      name: 'spawn_agent',
      type: 'function_call',
    },
    new Date(at),
    true,
  );
  const [call] = observer.snapshot().calls;
  expect(call?.label).toHaveLength(256);
  expect(call?.agentType).toHaveLength(256);
});
