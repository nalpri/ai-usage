import type { JsonValue } from '../digest';
import type { Fixture } from '../sandbox/fixture';
import { PRICED_MODEL } from './synthetic';

type Files = Fixture['files'];

export interface SyntheticThread {
  readonly at: string;
  /** The branch it began on and where its repository comes from, as Codex notes both of somebody's own session. */
  readonly branch?: { readonly name: string; readonly repository: string };
  readonly cachedTokens: number;
  readonly id: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/** One line as Codex writes it: when and what come first, so that a reader need not parse all of a long one. */
const rolloutLine = (at: string, type: string, payload: JsonValue): string =>
  `{"timestamp":${JSON.stringify(at)},"type":${JSON.stringify(type)},"payload":${JSON.stringify(payload)}}\n`;

/** One Codex transcript with one request, and what Codex counted for all of it a minute later. */
export const codexThread = (thread: SyntheticThread): Files => {
  const { at, branch, cachedTokens, id, inputTokens, outputTokens } = thread;
  const begunOn =
    branch === undefined
      ? {}
      : {
          git: { branch: branch.name, repository_url: branch.repository },
          source: 'cli',
          thread_source: 'user',
        };
  const endedAt = new Date(Date.parse(at) + 60_000).toISOString();
  const usage = {
    cached_input_tokens: cachedTokens,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens: inputTokens + outputTokens,
  };
  const lines = [
    rolloutLine(at, 'session_meta', { cwd: '/work/repository', id, timestamp: at, ...begunOn }),
    rolloutLine(at, 'event_msg', { message: 'Synthetic request', type: 'user_message' }),
    rolloutLine(endedAt, 'event_msg', { info: { total_token_usage: usage }, type: 'token_count' }),
  ];
  const [day = '', time = ''] = at.split('T');
  const name = `rollout-${day}T${time.slice(0, 8).replaceAll(':', '-')}-${id}.jsonl`;
  return {
    [`.codex/sessions/${day.replaceAll('-', '/')}/${name}`]: {
      content: lines.join(''),
      modifiedAt: endedAt,
    },
  };
};

export interface SnapshotSession {
  readonly at: string;
  readonly id: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface SnapshotMachine {
  readonly id: string;
  readonly label: string;
}

/** One Claude Code Session as a snapshot tells it: one answer of a model that costs 3 and 15 dollars for a million. */
export const snapshotRow = (
  { at, id, inputTokens, outputTokens }: SnapshotSession,
  machine: SnapshotMachine,
): Readonly<Record<string, JsonValue>> => ({
  activeDate: at,
  calls: 1,
  costActual: 0,
  costApprox: (inputTokens * 3 + outputTokens * 15) / 1_000_000,
  costKnown: true,
  date: at,
  durationMs: null,
  endDate: at,
  freshTokens: inputTokens + outputTokens,
  harness: 'Claude Code',
  lineDelta: null,
  linesAdded: null,
  linesDeleted: null,
  model: PRICED_MODEL,
  name: `claude ${id.slice(0, 8)}`,
  partial: false,
  project: 'repository',
  provider: 'Claude sub',
  sessionLabel: `claude ${id.slice(0, 8)}`,
  source: {
    harnessKey: 'claude',
    machineId: machine.id,
    machineLabel: machine.label,
    rootSourceSessionId: id,
    sourcePath: '/work/repository',
    sourceSessionId: id,
  },
  subagent: false,
  titleSource: 'id',
  tokCr: 0,
  tokCw: 0,
  tokIn: inputTokens,
  tokOut: outputTokens,
  tokenTotal: inputTokens + outputTokens,
  tools: 0,
  turns: 1,
});

export interface SyntheticSnapshot {
  readonly generatedAt: string;
  readonly machine: SnapshotMachine;
  readonly schemaVersion?: number;
  readonly sessions: readonly SnapshotSession[];
  readonly snapshotId: string;
}

/** The snapshot another machine exported, as its file holds it. */
export const snapshotOf = (snapshot: SyntheticSnapshot): Readonly<Record<string, JsonValue>> => {
  const { generatedAt, machine, schemaVersion = 3, sessions, snapshotId } = snapshot;
  return {
    generatedAt,
    machine: { ...machine },
    rows: sessions.map((session) => snapshotRow(session, machine)),
    schemaVersion,
    snapshotId,
    source: { appVersion: null, hostname: 'other-host', platform: 'macos' },
    warnings: [],
  };
};
