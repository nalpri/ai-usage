import { canonicalInstantFromDate, isCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { isRecord } from '@ai-usage/report-core/datasets';
import type { NativeLaunch } from './native-launches';

/**
 * How Codex records a sub-agent launch. The parent thread calls `spawn_agent`, whose output names the child: by
 * its agent path (`task_name`, for example `/root/review`), or by its thread id in the earlier protocol
 * (`agent_id`). A `followup_task` gives an existing child more work and names it by path or by the path's last
 * segment. `send_message` is not read: agents also use it to report back to their parent.
 */
export interface CodexLaunchCall {
  readonly agentPath: string | null;
  readonly agentType: string | null;
  readonly at: string;
  readonly callId: string;
  readonly childSessionId: string | null;
  readonly kind: NativeLaunch['kind'];
  readonly label: string | null;
  readonly turnId: string | null;
}

export interface CodexLaunchCalls {
  readonly calls: readonly CodexLaunchCall[];
  /** Launch calls seen but not kept: undated, without a call id, or past the bound. */
  readonly lost: number;
}

export const NO_CODEX_LAUNCH_CALLS: CodexLaunchCalls = { calls: [], lost: 0 };

/** The interaction budget of the session detail contract. */
const MAX_CODEX_LAUNCH_CALLS = 2048;
const MAX_IDENTIFIER_LENGTH = 512;
/** What the session detail contract accepts for a label or an agent type. */
const MAX_LABEL_LENGTH = 256;
const OUTPUT_TYPE = /"type"\s*:\s*"function_call_output"/u;
const CALL_ID = /"call_id"\s*:\s*"([^"\\]+)"/u;

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_IDENTIFIER_LENGTH ? value : null;

const labelText = (value: unknown): string | null => text(value)?.slice(0, MAX_LABEL_LENGTH) ?? null;

const decodedRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value !== 'string') {
    return isRecord(value) ? value : {};
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const launchKind = (payload: Record<string, unknown>): NativeLaunch['kind'] | null => {
  if (payload.type !== 'function_call') {
    return null;
  }
  if (payload.name === 'spawn_agent') {
    return 'spawn';
  }
  return payload.name === 'followup_task' ? 'message' : null;
};

const turnIdOf = (payload: Record<string, unknown>): string | null => {
  const metadata = payload.internal_chat_message_metadata_passthrough;
  return isRecord(metadata) ? text(metadata.turn_id) : null;
};

const callFrom = (
  payload: Record<string, unknown>,
  kind: NativeLaunch['kind'],
  callId: string,
  date: Date,
): CodexLaunchCall => {
  const input = decodedRecord(payload.arguments);
  return {
    agentPath: kind === 'message' ? text(input.target) : null,
    agentType: labelText(input.agent_type),
    at: canonicalInstantFromDate(date),
    callId,
    childSessionId: null,
    kind,
    label: labelText(input.task_name),
    turnId: turnIdOf(payload),
  };
};

/** A bounded accumulator called by the rollout parser with the events of the session itself, never a replayed one. */
export const createCodexLaunchObserver = () => {
  const calls = new Map<string, CodexLaunchCall>();
  let lost = 0;

  /** Whether a line the parser would drop is the output of a launch seen before. */
  const acceptsOutput = (prefix: string): boolean => {
    if (calls.size === 0 || !OUTPUT_TYPE.test(prefix)) {
      return false;
    }
    const callId = CALL_ID.exec(prefix)?.[1];
    return callId !== undefined && calls.get(callId)?.kind === 'spawn';
  };

  const visit = (payload: Record<string, unknown>, date: Date | null, owned: boolean): void => {
    const kind = launchKind(payload);
    const callId = text(payload.call_id);
    if (kind !== null) {
      if (!owned || (callId !== null && calls.has(callId))) {
        return;
      }
      if (callId === null || date === null || calls.size >= MAX_CODEX_LAUNCH_CALLS) {
        lost += 1;
        return;
      }
      calls.set(callId, callFrom(payload, kind, callId, date));
      return;
    }
    const call = payload.type === 'function_call_output' && callId !== null ? calls.get(callId) : undefined;
    if (call?.kind !== 'spawn') {
      return;
    }
    // A refused launch answers in plain text: it stays a launch without a child.
    const output = decodedRecord(payload.output);
    calls.set(call.callId, {
      ...call,
      agentPath: text(output.task_name) ?? call.agentPath,
      childSessionId: text(output.agent_id) ?? call.childSessionId,
    });
  };

  return { acceptsOutput, snapshot: (): CodexLaunchCalls => ({ calls: [...calls.values()], lost }), visit };
};

const nullableText = (value: unknown): value is string | null => value === null || text(value) !== null;
const nullableLabel = (value: unknown): value is string | null => value === null || labelText(value) === value;

const parseCodexLaunchCall = (value: unknown): CodexLaunchCall | null => {
  if (!isRecord(value)) {
    return null;
  }
  const { agentPath, agentType, at, callId, childSessionId, kind, label, turnId } = value;
  if (
    !(
      nullableText(agentPath) &&
      nullableLabel(agentType) &&
      nullableText(childSessionId) &&
      nullableLabel(label) &&
      nullableText(turnId) &&
      typeof at === 'string' &&
      isCanonicalInstant(at)
    ) ||
    typeof callId !== 'string' ||
    text(callId) === null ||
    (kind !== 'spawn' && kind !== 'message')
  ) {
    return null;
  }
  return { agentPath, agentType, at, callId, childSessionId, kind, label, turnId };
};

/** Launch calls read back from the rollout cache; null when any of them is not one this module wrote. */
export const parseCodexLaunchCalls = (value: unknown): CodexLaunchCalls | null => {
  if (!(isRecord(value) && Array.isArray(value.calls) && Number.isSafeInteger(value.lost) && Number(value.lost) >= 0)) {
    return null;
  }
  if (value.calls.length > MAX_CODEX_LAUNCH_CALLS) {
    return null;
  }
  const calls: CodexLaunchCall[] = [];
  for (const stored of value.calls) {
    const call = parseCodexLaunchCall(stored);
    if (call === null) {
      return null;
    }
    calls.push(call);
  }
  return { calls, lost: Number(value.lost) };
};

/** The calls of a session whose history sits in several rollouts (a resumed thread), each once. */
export const mergeCodexLaunchCalls = (readings: readonly CodexLaunchCalls[]): CodexLaunchCalls => {
  const calls = new Map<string, CodexLaunchCall>();
  for (const call of readings.flatMap((reading) => reading.calls)) {
    const known = calls.get(call.callId);
    if (known === undefined || (known.agentPath === null && known.childSessionId === null)) {
      calls.set(call.callId, call);
    }
  }
  return { calls: [...calls.values()], lost: readings.reduce((sum, { lost }) => sum + lost, 0) };
};

/** A child thread of the launching session, with the agent path Codex gave it (null in the earlier protocol). */
export interface CodexChildThread {
  readonly agentPath: string | null;
  readonly id: string;
}

const onlyMatch = (children: readonly CodexChildThread[], matches: (path: string) => boolean): string | null => {
  const found = children.filter(({ agentPath }) => agentPath !== null && matches(agentPath));
  return found.length === 1 ? (found[0]?.id ?? null) : null;
};

const childOf = (call: CodexLaunchCall, children: readonly CodexChildThread[]): string | null => {
  const path = call.agentPath;
  if (call.childSessionId !== null || path === null) {
    return call.childSessionId;
  }
  // Two children under one path cannot be told apart, so neither is named.
  return onlyMatch(children, (childPath) =>
    path.startsWith('/') ? childPath === path : childPath.endsWith(`/${path}`),
  );
};

/** The launches of a session, oldest first, each naming its child thread when the state database identifies it. */
export const codexLaunchesFromCalls = (
  sourceSessionId: string,
  calls: readonly CodexLaunchCall[],
  children: readonly CodexChildThread[],
): (NativeLaunch & { readonly turnId: string | null })[] =>
  calls
    .map((call) => {
      const childSourceSessionId = childOf(call, children);
      return {
        agentType: call.agentType,
        at: call.at,
        callId: call.callId,
        childSourceSessionId: childSourceSessionId === sourceSessionId ? null : childSourceSessionId,
        kind: call.kind,
        label: call.label,
        turnId: call.turnId,
      };
    })
    .sort((left, right) => left.at.localeCompare(right.at) || left.callId.localeCompare(right.callId));
