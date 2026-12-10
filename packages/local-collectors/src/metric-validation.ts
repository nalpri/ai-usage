import {
  formatLocalHistoryError,
  type LocalHistoryError,
  type LocalHistoryWarning,
} from '@ai-usage/local-machine/errors';

export * from '@ai-usage/local-machine/metric-validation';

export const metricValidationWarning = (
  harness: string,
  rejectedMetricRecords: number,
  context: Pick<LocalHistoryWarning, 'affectedSessions' | 'lastObservedAt'> = {},
): LocalHistoryWarning | null =>
  rejectedMetricRecords > 0
    ? {
        harness,
        operation: 'metricValidation',
        message: `Rejected ${rejectedMetricRecords} malformed ${harness} metric record(s).`,
        rejectedRecords: rejectedMetricRecords,
        ...context,
      }
    : null;

/**
 * Skill observations are not usage metrics, so their rejects get their own
 * operation. Folding them into `metricValidation` would report a changed skill
 * transcript shape as corrupted token counts, sending anyone reading the
 * warning to the wrong code.
 */
export const skillObservationValidationWarning = (
  harness: string,
  rejectedObservations: number,
): LocalHistoryWarning | null =>
  rejectedObservations > 0
    ? {
        harness,
        operation: 'skillObservationValidation',
        message: `Rejected ${rejectedObservations} malformed ${harness} skill observation record(s).`,
        rejectedRecords: rejectedObservations,
      }
    : null;

/**
 * A record the reader dropped for exceeding its per-line byte bound — most
 * often a pasted image inlined as base64. It gets its own operation because the
 * record was never seen by the parser: nothing about it was malformed, so
 * folding it into `metricValidation` would report a working harness as
 * corrupted. The session around it is still collected, which is exactly why the
 * loss has to be stated rather than inferred from a missing turn.
 */
export const oversizedHistoryLineWarning = (harness: string, oversizedLines: number): LocalHistoryWarning | null =>
  oversizedLines > 0
    ? {
        harness,
        operation: 'oversizedHistoryLine',
        message: `Dropped ${oversizedLines} oversized ${harness} history record(s); the affected sessions are lower bounds.`,
        rejectedRecords: oversizedLines,
      }
    : null;

/**
 * Lines the parser admitted and then could not read: not valid JSON (a record
 * still being written) or without a readable timestamp. The reader delivered
 * them, so they are neither oversized nor an unreadable file, and what they
 * carried is unknown: the sessions they touch are lower bounds and are never
 * retired on what remained.
 */
export const malformedHistoryLineWarning = (harness: string, malformedLines: number): LocalHistoryWarning | null =>
  malformedLines > 0
    ? {
        harness,
        operation: 'malformedHistoryLine',
        message: `Dropped ${malformedLines} unreadable ${harness} history record(s) (invalid JSON or no readable timestamp); the affected sessions are lower bounds.`,
        rejectedRecords: malformedLines,
      }
    : null;

/** Sessions held back from a pass because a copy of them sat in a history file it did not read. */
const withheldSessionsSentence = (withheldSessions: number): string =>
  withheldSessions > 0
    ? ` ${withheldSessions} session(s) with a copy among them were held back and keep their stored rows.`
    : '';

/** The count itself, for the control plane, which never forwards the local message. */
const withheldSessionsField = (withheldSessions: number): Pick<LocalHistoryWarning, 'withheldSessions'> =>
  withheldSessions > 0 ? { withheldSessions } : {};

/**
 * History files the reader could not open or decompress, so the sessions they
 * hold are missing from this pass. One warning carries the count because the
 * engine's sanitizer keeps only the operation code and `rejectedRecords`: one
 * warning per file would collapse into identical codes cut at its cap. The
 * first failure names its path for local diagnosis.
 */
export const unreadableHistoryFileWarning = (
  harness: string,
  failures: readonly LocalHistoryError[],
  withheldSessions = 0,
): LocalHistoryWarning | null => {
  const first = failures[0];
  if (!first) {
    return null;
  }
  return {
    harness,
    operation: 'unreadableHistoryFile',
    message: `Skipped ${failures.length} ${harness} history file(s) that could not be read; their sessions are missing from this pass.${withheldSessionsSentence(withheldSessions)} First: ${formatLocalHistoryError(first)}`,
    rejectedRecords: failures.length,
    ...withheldSessionsField(withheldSessions),
    ...(first.path ? { path: first.path } : {}),
  };
};

/**
 * History files past the file budget that a pass left out: it read the `kept` most recently
 * changed ones. An omitted file is indistinguishable from a pruned one, so the pass declares no
 * retirement and the sessions of the omitted files keep their stored rows. `withheldSessions`
 * counts the sessions held back because a copy of them was among the omitted files.
 */
export const omittedHistoryFilesWarning = (
  harness: string,
  omitted: number,
  kept: number,
  withheldSessions = 0,
): LocalHistoryWarning | null =>
  omitted > 0
    ? {
        harness,
        operation: 'historyFileBudget',
        message: `Read the ${kept} most recently changed ${harness} history files of ${kept + omitted}; ${omitted} older file(s) were not read this pass and their stored sessions are unchanged.${withheldSessionsSentence(withheldSessions)}`,
        rejectedRecords: omitted,
        ...withheldSessionsField(withheldSessions),
      }
    : null;

/**
 * History files holding more records than the parser reads. Each is read up to the budget, so its
 * session is collected as a lower bound instead of disappearing; the count says how many sessions
 * that applies to.
 */
export const recordBudgetHistoryFileWarning = (
  harness: string,
  files: number,
  budget: number,
): LocalHistoryWarning | null =>
  files > 0
    ? {
        harness,
        operation: 'historyRecordBudget',
        message: `${files} ${harness} history file(s) exceed the ${budget} record budget; their sessions count only the records within it and are lower bounds.`,
        rejectedRecords: files,
      }
    : null;

/**
 * Records of a type or layout the parser does not recognize. They change nothing it collected; the
 * warning makes a harness format change visible and names the types (at most eight) locally.
 */
export const unrecognizedHistoryRecordWarning = (
  harness: string,
  records: number,
  types: readonly string[],
): LocalHistoryWarning | null =>
  records > 0
    ? {
        harness,
        operation: 'unrecognizedRecordType',
        message: `Ignored ${records} ${harness} history record(s) of a type or layout this reader does not recognize${types.length > 0 ? ` (types: ${types.join(', ')})` : ''}; nothing collected depends on them.`,
        rejectedRecords: records,
      }
    : null;

/**
 * A secondary history directory whose walk failed, so the sessions under it
 * are missing from this pass while the rest of the source was collected. Its
 * file count is unknown, so no `rejectedRecords` is claimed.
 */
export const unlistedHistoryDirectoryWarning = (
  harness: string,
  failure: LocalHistoryError,
  description: string,
): LocalHistoryWarning => ({
  harness,
  operation: 'unlistedHistoryDirectory',
  message: `Could not list ${description}; the ${harness} sessions there are missing from this pass: ${formatLocalHistoryError(failure)}`,
  ...(failure.path ? { path: failure.path } : {}),
});

/**
 * The harness's thread-metadata database exists and could not be read. The sessions of the pass
 * are still collected, from their history files alone, so the fields the database adds (parent,
 * model, origin, title) are missing until a pass reads it again.
 */
export const unreadableThreadMetadataWarning = (harness: string, failure: LocalHistoryError): LocalHistoryWarning => ({
  harness,
  operation: `${harness}.threadMetadata`,
  message: `Could not read the ${harness} thread metadata database; this pass reports its sessions without the parent, model, origin and title recorded there: ${formatLocalHistoryError(failure)}`,
  ...(failure.path ? { path: failure.path } : {}),
});

/**
 * Child sessions held back from a pass because whether their usage belongs to
 * their root depends on an ancestor whose history was not read.
 */
export const deferredUsageOwnershipWarning = (harness: string, sessions: number): LocalHistoryWarning | null =>
  sessions > 0
    ? {
        harness,
        operation: 'deferredUsageOwnership',
        message: `Held back ${sessions} ${harness} child session(s) whose usage ownership depends on a parent history file that could not be read; they are decided again on the next pass.`,
        rejectedRecords: sessions,
      }
    : null;

/**
 * A bounded read that hit its bound. The standing rule is that partial data is
 * presented faithfully, so a truncated observation set has to say so rather
 * than silently reporting a smaller count as if it were complete.
 */
export const skillObservationTruncationWarning = (harness: string, limit: number): LocalHistoryWarning => ({
  harness,
  operation: 'skillObservationTruncated',
  message: `Read only the first ${limit} ${harness} skill observation record(s); the count is a lower bound.`,
});
