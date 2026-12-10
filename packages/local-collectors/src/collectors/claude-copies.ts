import path from 'node:path';
import { type ClaudeSessionCopyUsage, orderClaudeSessionCopies } from '@ai-usage/local-machine/claude-session-analysis';
import { mergeSessionLaunchEvidence, type SessionLaunchEvidence } from '@ai-usage/report-core/session-lineage';
import type { CollectorRow } from '../rtk-enrichment';
import type { ClaudeFileResult } from './claude-cache';

/**
 * The copies of one Claude session a pass read, and which of them it keeps: copy selection and the
 * withholding of sessions one of whose copies the pass did not read (ADR 0095, ADR 0111).
 */
export interface ClaudeParsedFile {
  filePath: string;
  result: ClaudeFileResult;
}

const rowTokenTotal = (row: CollectorRow): number => row.tokIn + row.tokOut + row.tokCr + row.tokCw;
const rowEndTime = (row: CollectorRow): number => (row.endDate ?? row.date)?.getTime() ?? 0;

/**
 * The copy rule's key (`orderClaudeSessionCopies`) for a copy already converted to a row, which a
 * cache hit holds instead of a parse: the row's tokens and last event are the parsed facts'.
 */
export const claudeRowCopyUsage = (row: CollectorRow | undefined): ClaudeSessionCopyUsage | null =>
  row ? { endedAtMs: rowEndTime(row), tokens: rowTokenTotal(row) } : null;

/**
 * The copies of one session, most complete first, by the reading module's one copy rule. Most
 * sessions have one copy, which needs no key: a warm pass orders every session.
 */
const orderClaudeCopies = (copies: readonly ClaudeParsedFile[]): readonly ClaudeParsedFile[] =>
  copies.length < 2
    ? copies
    : orderClaudeSessionCopies(
        copies.map((file) => ({ file, filePath: file.filePath, usage: claudeRowCopyUsage(file.result.rows[0]) })),
      ).map(({ file }) => file);

/**
 * One transcript per session. A sub-agent transcript is copied under every parent that forked or
 * resumed the conversation, so the same session id can appear in two `subagents/` folders; the
 * copies are identical or one is a prefix of the other. Keeping the most complete copy (most
 * deduplicated usage, then the later last event, then the path) makes the result independent of
 * the walk order instead of letting the store keep whichever copy it saw last. A session is
 * retired only when every copy positively parsed without usage.
 */
export const selectClaudeTranscripts = (
  files: readonly ClaudeParsedFile[],
): { duplicates: number; retained: ClaudeParsedFile[]; retiredSourceSessionIds: string[] } => {
  const copiesBySession = new Map<string, ClaudeParsedFile[]>();
  for (const file of files) {
    const sourceSessionId = path.basename(file.filePath, '.jsonl');
    const copies = copiesBySession.get(sourceSessionId) ?? [];
    copies.push(file);
    copiesBySession.set(sourceSessionId, copies);
  }
  const retained: ClaudeParsedFile[] = [];
  const retiredSourceSessionIds: string[] = [];
  let duplicates = 0;
  for (const [sourceSessionId, copies] of copiesBySession) {
    const [winner, ...others] = orderClaudeCopies(copies);
    if (!winner) {
      continue;
    }
    // Launch evidence ignores the usage winner: another copy may hold a launch it lacks. A copy
    // parsed without usage made no call; any other copy without evidence leaves the capture partial.
    const evidence = winner.result.launchEvidence;
    const launchEvidence =
      evidence && others.length > 0
        ? mergeSessionLaunchEvidence(
            evidence,
            others.flatMap(({ result }) => (result.parsedWithoutUsage ? [] : [result.launchEvidence])),
          )
        : evidence;
    retained.push(launchEvidence === evidence ? winner : { ...winner, result: { ...winner.result, launchEvidence } });
    duplicates += copies.length - 1;
    if (winner.result.rows.length === 0 && copies.every((copy) => copy.result.parsedWithoutUsage)) {
      retiredSourceSessionIds.push(sourceSessionId);
    }
  }
  return { duplicates, retained, retiredSourceSessionIds: retiredSourceSessionIds.sort() };
};

/** Per cause of withholding: a copy left out past the file budget, or one that failed to read. */
export interface ClaudeWithholding<T> {
  omitted: T;
  unreadable: T;
}

/**
 * The rows of a session one of whose copies this pass did not read are withheld (ADR 0095): the
 * unread copy may be the fuller one, and a shorter row would overwrite the stored one. A withheld
 * session keeps its stored row, which stays active, and is read again on a pass that sees every copy.
 * The sessions held back are counted by the cause that held them, in that cause's warning.
 *
 * Launch evidence is returned for every retained file, a withheld session's included: its read copies
 * may hold a launch the stored capture lacks, and the store never deletes an edge (ADR 0111). It is
 * partial there, since the copy not read may hold another launch.
 */
export const withholdClaudeSessions = (
  retained: readonly ClaudeParsedFile[],
  causes: ClaudeWithholding<ReadonlySet<string>>,
): { evidence: SessionLaunchEvidence[]; files: ClaudeParsedFile[]; withheld: ClaudeWithholding<number> } => {
  const withheld = { omitted: new Set<string>(), unreadable: new Set<string>() };
  const evidence: SessionLaunchEvidence[] = [];
  const files = retained.map((file) => {
    const sessionId = path.basename(file.filePath, '.jsonl');
    const omitted = file.result.rows.length > 0 && causes.omitted.has(sessionId);
    const unreadable = file.result.rows.length > 0 && causes.unreadable.has(sessionId);
    if (omitted) {
      withheld.omitted.add(sessionId);
    }
    if (unreadable) {
      withheld.unreadable.add(sessionId);
    }
    const held = omitted || unreadable;
    const capture = file.result.launchEvidence;
    if (capture) {
      evidence.push(held ? { ...capture, complete: false } : capture);
    }
    return held ? { ...file, result: { ...file.result, rows: [] } } : file;
  });
  return { evidence, files, withheld: { omitted: withheld.omitted.size, unreadable: withheld.unreadable.size } };
};

/** A pass that left files out cannot tell an omitted copy from a pruned one, so it retires nothing (ADR 0095). */
export const claudeRetirements = (retired: readonly string[], omittedFiles: number): readonly string[] =>
  omittedFiles > 0 ? [] : retired;
