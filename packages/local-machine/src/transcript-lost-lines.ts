import type {
  SessionDetail,
  SessionDetailCoverageFact,
  SessionDetailCoverageReason,
} from '@ai-usage/report-core/session-detail';

/** The lines one read of a transcript could not turn into records, counted by cause. */
export interface TranscriptLostLines {
  /** Lines the reader could not use as a record: not JSON, or (Codex) a record without a readable timestamp. */
  readonly malformed: number;
  /** Lines the reader dropped for exceeding its per-line byte bound. */
  readonly oversized: number;
}

/**
 * Lines a reading could not turn into records may have held a prompt or a turn, so the rounds are
 * partial. Each cause adds its own reason (`record-malformed`, `record-oversized`): the two have
 * different remedies, and the panel's sentence must be true of the session it describes. The
 * omitted count grows by every lost line; a count already unknown stays unknown, and the reasons
 * the grouping already carries are kept. The projection stays the one the collected row holds.
 */
export const withLostLines = (detail: SessionDetail, lost: TranscriptLostLines): SessionDetail => {
  const added: SessionDetailCoverageReason[] = [];
  if (lost.malformed > 0) {
    added.push('record-malformed');
  }
  if (lost.oversized > 0) {
    added.push('record-oversized');
  }
  if (added.length === 0) {
    return detail;
  }
  const lostLines = lost.malformed + lost.oversized;
  const { grouping } = detail.coverage;
  const coverage: SessionDetailCoverageFact =
    grouping.status === 'complete'
      ? { omittedCount: lostLines, reasons: added, status: 'partial' }
      : {
          omittedCount: grouping.omittedCount === null ? null : grouping.omittedCount + lostLines,
          reasons: [...grouping.reasons, ...added.filter((reason) => !grouping.reasons.includes(reason))],
          status: grouping.status,
        };
  return { ...detail, coverage: { ...detail.coverage, grouping: coverage } };
};
