/**
 * Which records of a Claude Code transcript the session wrote itself (ADR 0099).
 *
 * A forked or resumed session's transcript starts with a copy of the session it continues. Claude
 * Code marks each copied record in one of two ways: a `forkedFrom` object, or the origin's
 * `sessionId` kept on a top-level copy. The copied block always leads the file, so a session's own
 * records are a suffix of its transcript. Every reader of a transcript (the usage parser, the skill
 * extraction and, through the parser, the session analysis) skips the replayed prefix this module
 * measures, so a replayed model call counts only in the session that made it.
 *
 * The rule reads the replaying transcript alone: no other file, no store state.
 */
import { isRecord } from '@ai-usage/report-core/datasets';

/** Record types Claude Code writes without a `sessionId` inside a replayed block; the scan goes on past them. */
const SESSIONLESS_HOUSEKEEPING_TYPES: ReadonlySet<string> = new Set([
  'file-history-delta',
  'file-history-snapshot',
  'launched',
  'started',
]);

type ScanStep = 'end' | 'mark' | 'pass';

const scanStep = (value: unknown, sourceSessionId: string, subAgent: boolean): ScanStep => {
  if (!isRecord(value)) {
    return 'end';
  }
  if (isRecord(value.forkedFrom)) {
    return 'mark';
  }
  if (!Object.hasOwn(value, 'sessionId')) {
    return typeof value.type === 'string' && SESSIONLESS_HOUSEKEEPING_TYPES.has(value.type) ? 'pass' : 'end';
  }
  // A sub-agent transcript carries its parent's session id by design: that is lineage, not a copy.
  return !subAgent && typeof value.sessionId === 'string' && value.sessionId !== sourceSessionId ? 'mark' : 'end';
};

/** How many leading records a Claude transcript replays from the session it forked or resumed (ADR 0099); the rest are the session's own. */
export const claudeReplayedPrefixLength = (input: {
  readonly isAgentFile?: boolean;
  readonly records: readonly unknown[];
  readonly sourceSessionId: string;
}): number => {
  // The name guards a caller that forgets the flag, which would otherwise drop a sub-agent's records.
  const subAgent = input.isAgentFile === true || input.sourceSessionId.startsWith('agent-');
  let length = 0;
  for (let index = 0; index < input.records.length; index += 1) {
    const step = scanStep(input.records[index], input.sourceSessionId, subAgent);
    if (step === 'end') {
      break;
    }
    if (step === 'mark') {
      length = index + 1;
    }
  }
  return length;
};
