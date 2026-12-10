import type { SourceWarning } from '@ai-usage/report-core/source-control';
import { sourceControlBounds } from '@ai-usage/report-core/source-control';

const MAX_REPORTED_COUNT = 1_000_000;
const MAX_WARNING_CODE_CHARACTERS = 64;
// A fixed collection-wide window, independent of the report's selected period.
const RECENT_METRIC_WINDOW_MS = 7 * 86_400_000;
const warningCodeCharacters = /[^a-zA-Z0-9._-]/g;
const THREAD_METADATA_SUFFIX = '.threadMetadata';

export interface SanitizableSourceWarning {
  readonly affectedSessions?: number;
  readonly lastObservedAt?: string;
  readonly operation?: string;
  readonly rejectedRecords?: number;
  readonly withheldSessions?: number;
}

/** A count is published only as a safe integer in (0, 1,000,000]; anything else is absent. */
const validCount = (value: number | undefined): number | null =>
  value !== undefined && Number.isSafeInteger(value) && value > 0 && value <= MAX_REPORTED_COUNT ? value : null;

interface WarningCounts {
  /** Validated `affectedSessions`. */
  readonly affected: number | null;
  /** Validated `rejectedRecords`. */
  readonly rejected: number | null;
  /** Validated `withheldSessions`. */
  readonly withheld: number | null;
}

/** Builds a published sentence from the source label and validated counts only; `null` asks for the fallback. */
type WarningSentence = (label: string, counts: WarningCounts) => string | null;

const withRejected =
  (sentence: (label: string, rejected: number, counts: WarningCounts) => string): WarningSentence =>
  (label, counts) =>
    counts.rejected === null ? null : sentence(label, counts.rejected, counts);

/** The count when valid, `some` otherwise: the code's own sentence either way, never the fallback. */
const rejectedOrSome =
  (sentence: (label: string, rejected: number | 'some') => string): WarningSentence =>
  (label, counts) =>
    sentence(label, counts.rejected ?? 'some');

const withAffected =
  (sentence: (label: string, affected: number) => string): WarningSentence =>
  (label, counts) =>
    counts.affected === null ? null : sentence(label, counts.affected);

const withheldPart = ({ withheld }: WarningCounts): string =>
  withheld === null ? '' : ` ${withheld} session(s) were held back and keep their stored rows.`;

const threadMetadataSentence: WarningSentence = (label) =>
  `${label} could not read its thread metadata; parent, model, origin and title are missing this pass.`;

/**
 * A warning the engine adds after collection (a store refusal, a retirement conflict, the Claude retention
 * check, a failed Desktop read-back). It goes ahead of the collector's warnings before the cap, so a
 * collector that fills the cap cannot push it out.
 */
interface EngineAddedSentence {
  readonly engineAdded: true;
  readonly sentence: WarningSentence;
}

const engineAdded = (sentence: WarningSentence): EngineAddedSentence => ({ engineAdded: true, sentence });

// The one place that decides what a warning code says on the control plane. A collector's own message
// may hold a path, a SQL text or a record type name, so it never crosses; each sentence is built from
// the source label and validated integers. A fixed code missing here publishes the generic fallback.
// `metricValidation` is dated separately below; `<harness>.threadMetadata` matches by its suffix.
// An entry wrapped in `engineAdded` is published ahead of the collector's warnings.
const operationMessages: Readonly<Record<string, WarningSentence | EngineAddedSentence>> = {
  'claude.lineage-conflict': withAffected(
    (label, a) => `${label}: ${a} session(s) have conflicting lineage evidence; no ambiguous parent is added.`,
  ),
  'claude.lineage-partial': withAffected(
    (label, a) => `${label}: ${a} session(s) have incomplete launch evidence; related sessions may be unlinked.`,
  ),
  'claude.lineage-unresolved': withAffected(
    (label, a) =>
      `${label}: ${a} session link(s) name a session absent from collected history; related work may be missing.`,
  ),
  'claude.settings': engineAdded(
    (label) =>
      `${label} history may be deleted by Claude Code's transcript retention; check cleanupPeriodDays in its settings.`,
  ),
  'claudeDesktopSessions.clamped': withRejected(
    (label, n) => `${label} kept ${n} session file(s) with fields cut to the Work attention bounds.`,
  ),
  'claudeDesktopSessions.invalidJson': withRejected(
    (label, n) => `${label} rejected ${n} session file(s) that are not valid JSON.`,
  ),
  'claudeDesktopSessions.notRegularFile': withRejected(
    (label, n) => `${label} did not read ${n} registry item(s) that are not regular files.`,
  ),
  'claudeDesktopSessions.oversized': withRejected(
    (label, n) => `${label} did not read ${n} session file(s) larger than the file size bound.`,
  ),
  'claudeDesktopSessions.rejectedFormat': withRejected(
    (label, n) => `${label} rejected ${n} session file(s) that are not a valid session record.`,
  ),
  'claudeDesktopSessions.storeRefused': engineAdded(
    withRejected((label, n) => `The usage store refused ${n} ${label} record(s); they are missing from this pass.`),
  ),
  // Set when the file bound stops the scan and when a directory cannot be listed (the scan goes on);
  // an unlistable directory may hold no session file, so the sentence does not claim one was missed.
  'claudeDesktopSessions.truncated': (label) =>
    `${label} read only part of the session registry; some session files may not have been read this pass.`,
  'claudeDesktopSessions.unreadable': withRejected(
    (label, n) => `${label} could not read ${n} session file(s) or their modification time this pass.`,
  ),
  'claudeDesktopSessions.wakeReadFailed': engineAdded(
    () =>
      'Claude Desktop sessions could not be read back after the import; every work fact producer was asked to read them itself.',
  ),
  // A collection cache is disposable: its failure costs a pass time, never usage, and the collector says so
  // rather than falling back silently. "May": the Codex resident index keeps a running engine warm without it.
  'collectionCache.oversize': (label) =>
    `${label} did not save its collection cache because it is over the cache size bound, so a later pass may read the same history again; usage is unaffected.`,
  'collectionCache.unreadable': (label) =>
    `${label} could not read its collection cache, so this pass read all its history again; usage is unaffected.`,
  'collectionCache.unwritable': (label) =>
    `${label} could not save its collection cache, so a later pass may read the same history again; usage is unaffected.`,
  'cursor.workspaceStorage': (label) =>
    `${label} read only part of the workspace storage; some sessions carry no project.`,
  'cursorCsv.deferred': (label) =>
    `${label} did not reconcile the usage export because the Cursor database could not be read.`,
  'cursorCsv.input': (label) => `${label}: a configured usage export path does not exist.`,
  // A row holding more export turns than the store bound is left out of the declaration (ADR 0100), so
  // a superseded row that recorded those turns comes back beside it: a duplicate, never a loss.
  'cursorCsv.sourceTurnsSkipped': rejectedOrSome(
    (label, n) =>
      `${label} did not record the source turns of ${n} row(s) above the per-row turn bound; an older export row holding those turns may count them a second time.`,
  ),
  'cursorCsv.supersessionSkipped': (label) =>
    `${label} skipped replacing export rows this pass; the older rows stay active.`,
  deferredUsageOwnership: withRejected(
    (label, n) => `${label} held back ${n} child session(s) until their parent history can be read.`,
  ),
  historyFileBudget: withRejected(
    (label, n, counts) =>
      `${label} read its most recently changed history files; ${n} older file(s) were left out this pass and their sessions keep their stored rows.${withheldPart(counts)}`,
  ),
  historyRecordBudget: withRejected(
    (label, n) => `${label}: ${n} history file(s) exceed the record budget; their sessions are lower bounds.`,
  ),
  // Launch evidence is not report data (ADR 0111): a refused parent's evidence is not stored, its
  // earlier edges stay, and no usage row changes.
  'launchEvidence.storeRefused': engineAdded(
    rejectedOrSome(
      (label, n) =>
        `${label}: the usage store refused the launch evidence of ${n} session(s); it was not stored this pass and usage is unaffected.`,
    ),
  ),
  malformedHistoryLine: withRejected(
    (label, n) => `${label} dropped ${n} unreadable history record(s); the affected sessions are lower bounds.`,
  ),
  oversizedHistoryLine: withRejected(
    (label, n) => `${label} dropped ${n} oversized history record(s); the affected sessions are lower bounds.`,
  ),
  'rowRetirement.emittedAndRetired': engineAdded(
    withRejected((label, n) => `${label} both collected and retired ${n} session(s) in one pass; they stay active.`),
  ),
  'rowRetirement.storeRefused': engineAdded(
    withRejected((label, n) => `The usage store refused to retire ${n} ${label} session(s); they stay active.`),
  ),
  'rowSupersession.storeRefused': engineAdded(
    withRejected((label, n) => `The usage store refused ${n} ${label} row replacement(s); the older rows stay active.`),
  ),
  skillObservationTruncated: (label) =>
    `${label} read only part of the skill observations; their count is a lower bound.`,
  skillObservationValidation: withRejected(
    (label, n) => `${label} rejected ${n} malformed skill observation record(s); usage is unaffected.`,
  ),
  unlistedHistoryDirectory: (label) =>
    `${label} could not list one history directory; the sessions there are missing from this pass.`,
  unreadableHistoryFile: withRejected(
    (label, n, counts) =>
      `${label} could not read ${n} history file(s); their sessions are missing from this pass.${withheldPart(counts)}`,
  ),
  unrecognizedRecordType: withRejected(
    (label, n) =>
      `${label} ignored ${n} history record(s) of a type or layout it does not recognize; nothing collected depends on them.`,
  ),
};

const operationEntry = (operation: string | undefined): WarningSentence | EngineAddedSentence | undefined => {
  if (operation === undefined) {
    return;
  }
  if (Object.hasOwn(operationMessages, operation)) {
    return operationMessages[operation];
  }
  return operation.length > THREAD_METADATA_SUFFIX.length && operation.endsWith(THREAD_METADATA_SUFFIX)
    ? threadMetadataSentence
    : undefined;
};

const operationSentence = (operation: string | undefined): WarningSentence | undefined => {
  const entry = operationEntry(operation);
  return typeof entry === 'object' ? entry.sentence : entry;
};

const isEngineAdded = (warning: SanitizableSourceWarning): boolean =>
  typeof operationEntry(warning.operation) === 'object';

const rejectedRecordDescription = (rejectedRecords: number): string =>
  `${rejectedRecords} local ${rejectedRecords === 1 ? 'record' : 'records'}`;

// Every code without a sentence, and every sentence without its valid count, reads as a failed read.
const fallbackMessage = (label: string, rejected: number | null): string =>
  rejected === null
    ? `${label} completed with an incomplete or rejected local record.`
    : `${label} rejected ${rejectedRecordDescription(rejected)} as incomplete or malformed.`;

const warningMessage = (label: string, warning: SanitizableSourceWarning): string => {
  const counts: WarningCounts = {
    affected: validCount(warning.affectedSessions),
    rejected: validCount(warning.rejectedRecords),
    withheld: validCount(warning.withheldSessions),
  };
  return operationSentence(warning.operation)?.(label, counts) ?? fallbackMessage(label, counts.rejected);
};

const warningCode = (operation: string | undefined): string => {
  const code = (operation ?? 'collector-warning')
    .replace(warningCodeCharacters, '-')
    .slice(0, MAX_WARNING_CODE_CHARACTERS);
  return code || 'collector-warning';
};

const datedMetricWarning = (warning: SanitizableSourceWarning, now: Date): SourceWarning | null => {
  const rejected = validCount(warning.rejectedRecords);
  const observedAt = warning.lastObservedAt === undefined ? Number.NaN : Date.parse(warning.lastObservedAt);
  if (
    warning.operation !== 'metricValidation' ||
    rejected === null ||
    warning.affectedSessions === undefined ||
    !Number.isSafeInteger(warning.affectedSessions) ||
    warning.affectedSessions <= 0 ||
    warning.affectedSessions > rejected ||
    !Number.isFinite(observedAt) ||
    observedAt > now.getTime()
  ) {
    return null;
  }
  const historical = observedAt < now.getTime() - RECENT_METRIC_WINDOW_MS;
  return {
    code: historical ? 'historicalMetricValidation' : 'metricValidation',
    message: `${warning.affectedSessions} ${historical ? 'historical ' : ''}${warning.affectedSessions === 1 ? 'session has' : 'sessions have'} uncertain metrics (${rejectedRecordDescription(rejected)}; latest occurrence: ${new Date(observedAt).toISOString().slice(0, 10)}).${historical ? ' No metric anomalies in the last 7 days.' : ''}`,
  };
};

// Collector messages, paths, SQL, and causes stay below this boundary. Only a bounded operation code
// and a sentence built from validated aggregate counts/dates may enter the source-control projection.
// Engine-added warnings go first (a stable partition: both groups keep their order), then the cap keeps
// the first ones; the collector's own order decides what it drops among the rest.
export const sanitizeSourceWarnings = (
  label: string,
  warnings: readonly SanitizableSourceWarning[],
  now = new Date(),
): readonly SourceWarning[] =>
  [...warnings.filter(isEngineAdded), ...warnings.filter((warning) => !isEngineAdded(warning))]
    .slice(0, sourceControlBounds.maxWarningsPerSource)
    .map(
      (warning) =>
        datedMetricWarning(warning, now) ?? {
          code: warningCode(warning.operation),
          message: warningMessage(label, warning),
        },
    );
