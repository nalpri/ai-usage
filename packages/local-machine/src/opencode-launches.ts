import { isRecord } from '@ai-usage/report-core/datasets';
import { parseFiniteTimestamp } from './metric-validation';
import type { NativeLaunch } from './native-launches';
import {
  OPENCODE_TOOL_PART_PREDICATE,
  OPENCODE_V2_TOOL_CONTENT_PREDICATE,
  type OpenCodeSchemaKind,
} from './opencode-schema';

/**
 * How OpenCode records a sub-agent call. The tool was `task` and is now `subagent`; its result metadata names the
 * child session (`sessionId`, then `sessionID`), and its input names an existing one when the call resumes it.
 * The tool item sits in a legacy `part` row, in the assistant message's content, or, since OpenCode moved parts
 * out of the message again, in a `session_part` row.
 */
const childColumn = (item: string): string =>
  `COALESCE(json_extract(${item}, '$.state.metadata.sessionID'), json_extract(${item}, '$.state.metadata.sessionId'))`;

const launchColumns = (item: string, fallbackAt: string): string => `
  COALESCE(json_extract(${item}, '$.callID'), json_extract(${item}, '$.id')) AS call_id,
  ${childColumn(item)} AS child_id,
  COALESCE(json_extract(${item}, '$.state.input.sessionID'), json_extract(${item}, '$.state.input.task_id')) AS resumed_id,
  COALESCE(json_extract(${item}, '$.state.input.agent'), json_extract(${item}, '$.state.input.subagent_type')) AS agent_type,
  substr(json_extract(${item}, '$.state.input.description'), 1, 256) AS label,
  COALESCE(json_extract(${item}, '$.state.time.start'), json_extract(${item}, '$.time.created'), ${fallbackAt}) AS at`;

const launchTool = (item: string): string =>
  `COALESCE(json_extract(${item}, '$.tool'), json_extract(${item}, '$.name')) IN ('task', 'subagent')`;

/** A fork copies its origin's calls: one that names the child of another session is not a launch of this one. */
const ownLaunch = (item: string, table: 'session' | 'session_v2', sessionId: string): string =>
  `NOT EXISTS (SELECT 1 FROM ${table} child WHERE child.id = ${childColumn(item)} AND child.parent_id <> ${sessionId})`;

/** The parents worth scanning in a whole-database read: a content scan of every message is far dearer. */
const parentsOf = (table: 'session' | 'session_v2'): string =>
  `IN (SELECT parent_id FROM ${table} WHERE parent_id IS NOT NULL)`;

const legacyLaunches = (sessions: string): string => `
SELECT session_id, message_id, ${launchColumns('data', 'time_created')}
FROM part
WHERE session_id ${sessions} AND ${OPENCODE_TOOL_PART_PREDICATE} AND ${launchTool('data')}
  AND ${ownLaunch('part.data', 'session', 'part.session_id')}
ORDER BY session_id, at, call_id
LIMIT ?`;

/** The message's own creation is not the call's: a call its item does not date is counted, never placed. */
const contentLaunches = (sessions: string): string => `
SELECT sm.session_id, sm.id AS message_id, ${launchColumns('c.value', 'NULL')}
FROM session_message sm, json_each(sm.data, '$.content') c
WHERE sm.session_id ${sessions} AND ${OPENCODE_V2_TOOL_CONTENT_PREDICATE} AND ${launchTool('c.value')}
  AND ${ownLaunch('c.value', 'session_v2', 'sm.session_id')}
ORDER BY sm.session_id, at, call_id
LIMIT ?`;

const partLaunches = (sessions: string): string => `
SELECT session_id, message_id, ${launchColumns('data', 'time_created')}
FROM session_part
WHERE session_id ${sessions} AND type = 'tool' AND json_valid(data) AND ${launchTool('data')}
  AND ${ownLaunch('session_part.data', 'session_v2', 'session_part.session_id')}
ORDER BY session_id, at, call_id
LIMIT ?`;

/** The launch reads of one schema: of one session (`?` first) or of every session that has a child. */
export const openCodeLaunchQueries = (
  kind: OpenCodeSchemaKind,
  tables: ReadonlySet<string>,
  scope: 'every-parent' | 'one-session',
): string[] => {
  const one = scope === 'one-session';
  if (kind === 'legacy') {
    return [legacyLaunches(one ? '= ?' : parentsOf('session'))];
  }
  const sessions = one ? '= ?' : parentsOf('session_v2');
  return [contentLaunches(sessions), ...(tables.has('session_part') ? [partLaunches(sessions)] : [])];
};

export interface OpenCodeLaunchRow {
  readonly agent_type: unknown;
  readonly at: unknown;
  readonly call_id: unknown;
  readonly child_id: unknown;
  readonly label: unknown;
  readonly message_id: unknown;
  readonly resumed_id: unknown;
  readonly session_id: unknown;
}

export interface OpenCodeLaunch extends NativeLaunch {
  readonly messageId: string | null;
}

const boundedText = (value: unknown, maximumLength: number): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const text = value.trim();
  return text.length > 0 && text.length <= maximumLength ? text : null;
};

/**
 * The launches of one session, oldest first. A call that resumes a session, or names one an earlier call already
 * started, is a message to it. A call that asked to resume a session and answered with another one started it. `rejected` counts the calls without a usable id or date, which are never placed.
 */
export const openCodeLaunchesFromRows = (
  sourceSessionId: string,
  rows: readonly OpenCodeLaunchRow[],
): { launches: OpenCodeLaunch[]; rejected: number } => {
  const calls = new Map<string, Omit<OpenCodeLaunch, 'kind'> & { resumes: boolean }>();
  let rejected = 0;
  for (const row of rows) {
    const callId = isRecord(row) ? boundedText(row.call_id, 512) : null;
    const at = parseFiniteTimestamp(row.at);
    if (callId === null || !at.ok) {
      rejected += 1;
      continue;
    }
    const childId = boundedText(row.child_id, 512);
    const resumedId = boundedText(row.resumed_id, 512);
    calls.set(callId, {
      agentType: boundedText(row.agent_type, 256),
      at: at.value.toISOString(),
      callId,
      childSourceSessionId: childId === sourceSessionId ? null : childId,
      label: boundedText(row.label, 256),
      messageId: boundedText(row.message_id, 512),
      resumes: resumedId !== null && (childId === null || childId === resumedId),
    });
  }
  const started = new Set<string>();
  const launches = [...calls.values()]
    .sort((left, right) => left.at.localeCompare(right.at) || left.callId.localeCompare(right.callId))
    .map(({ resumes, ...call }): OpenCodeLaunch => {
      const known = call.childSourceSessionId !== null && started.has(call.childSourceSessionId);
      if (call.childSourceSessionId !== null) {
        started.add(call.childSourceSessionId);
      }
      return { ...call, kind: resumes || known ? 'message' : 'spawn' };
    });
  return { launches, rejected };
};
