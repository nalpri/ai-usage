import type { SourceControlEntryView } from '@ai-usage/report-core/source-control';
import type { SourceControlClientState } from '../../foundation/source-control-client';
import {
  hasOnlyHistoricalWarnings,
  presentSourceState,
  type SourcePresentationTone,
} from '../../foundation/source-control-presentation-model';
import { sourcesInGroup } from './model';

export interface SourceControlSummaryStatus {
  readonly detail: string;
  /** `snapshot.generation`, or null before the engine has pushed its first snapshot. */
  readonly generation: number | null;
  readonly historicalSources: readonly string[];
  readonly label: string;
  readonly phase:
    | 'checking'
    | 'collecting'
    | 'preparing'
    | 'queued'
    | 'current'
    | 'inactive'
    | 'waiting'
    | 'attention'
    | 'unavailable'
    | 'failed';
  readonly tone: SourcePresentationTone;
  /** Enabled sources with a current problem, shown in the collection details. */
  readonly warningSources: readonly string[];
}

const WARNING_TONES: readonly SourcePresentationTone[] = ['danger', 'warning'];

type FreshnessEvidence = 'inactive' | 'unproven' | 'proven';

/**
 * "Up to date" is a claim, so it needs positive evidence: an enabled session source that detected
 * input and finished a successful (or warned) collection. The in-memory publication outcome is not
 * evidence either way: after an engine restart with no new data it reads `not-run` while a good
 * revision is still served, a failed publication has its own branch above, and a missing served
 * revision is the report's own `no-publication` state.
 */
const freshnessEvidence = (enabledSources: readonly SourceControlEntryView[]): FreshnessEvidence => {
  const detectedSessionSources = sourcesInGroup(enabledSources, 'sessions').filter(
    (source) => source.availability === 'detected',
  );
  if (detectedSessionSources.length === 0) {
    return 'inactive';
  }
  return detectedSessionSources.some((source) => source.lastOutcome === 'success' || source.lastOutcome === 'warning')
    ? 'proven'
    : 'unproven';
};

/**
 * The header pill's whole derivation, as a total function of the engine's own source-control state.
 * The signature is the guarantee: no report, filter, route or query value can reach the label, so a
 * change in what it says is always a change in what the engine pushed — which is what the generation
 * stamped next to it lets a reader confirm.
 */
export const summarizeSourceControlStatus = (state: SourceControlClientState): SourceControlSummaryStatus => {
  const { connection, snapshot } = state;
  const enabledSources = snapshot?.sources.filter((source) => source.policy === 'enabled') ?? [];
  const warningSources = enabledSources
    .filter(
      (source) =>
        source.availability !== 'not-detected' &&
        source.availability !== 'unsupported' &&
        source.lifecycle !== 'pausing' &&
        WARNING_TONES.includes(presentSourceState(source).tone),
    )
    .map((source) => source.label);
  // 'stopped' is the state before the client has even been started — which is what the server render
  // and every frame before hydration see. Reporting that as "Unavailable" told the user sources were
  // broken when nothing had been attempted yet, so not-yet-known reads as its own neutral state.
  const awaitingFirstSnapshot = !snapshot && (connection === 'stopped' || connection === 'connecting');
  const generation = snapshot?.generation ?? null;
  const historicalSources = enabledSources.filter(hasOnlyHistoricalWarnings).map((source) => source.label);
  const common = { generation, warningSources, historicalSources };

  if (awaitingFirstSnapshot) {
    return {
      ...common,
      label: 'Checking…',
      tone: 'info',
      phase: 'checking',
      detail: 'Checking collection status. Your saved data remains available.',
    };
  }
  if (!snapshot) {
    return {
      ...common,
      label: connection === 'protocol-mismatch' ? 'Incompatible' : 'Unavailable',
      tone: 'warning',
      phase: 'unavailable',
      detail: 'Collection status is unavailable. Your saved data remains available.',
    };
  }
  if (connection === 'protocol-mismatch') {
    return {
      ...common,
      label: 'Incompatible',
      tone: 'warning',
      phase: 'unavailable',
      detail: 'The collection status connection is incompatible. Open Sources for details.',
    };
  }
  if (connection === 'disconnected') {
    return {
      ...common,
      label: 'Reconnecting',
      tone: 'warning',
      phase: 'unavailable',
      detail: 'Reconnecting to collection status. Freshness cannot currently be confirmed.',
    };
  }
  if (snapshot.runningCount > 0) {
    const running = snapshot.sources.filter(({ lifecycle }) => lifecycle === 'running' || lifecycle === 'pausing');
    return {
      ...common,
      label: 'Updating…',
      tone: 'info',
      phase: 'collecting',
      detail: `Collecting ${running.map(({ label }) => label).join(', ') || 'local usage'}. You can keep exploring.`,
    };
  }
  if (snapshot.publication.running) {
    return {
      ...common,
      label: 'Preparing…',
      tone: 'info',
      phase: 'preparing',
      detail: 'Preparing the updated report. Your current data remains available.',
    };
  }
  if (snapshot.publication.lastOutcome === 'failed') {
    return {
      ...common,
      label: 'Update failed',
      tone: 'danger',
      phase: 'failed',
      detail: snapshot.publication.lastFailure ?? 'Report preparation failed. Your previous report is still available.',
    };
  }
  if (snapshot.publication.queued || snapshot.publication.pendingDemand || snapshot.queueDepth > 0) {
    return {
      ...common,
      label: 'Update queued',
      tone: 'info',
      phase: 'queued',
      detail: 'An update is queued. Collection runs automatically in the background.',
    };
  }
  if (warningSources.length > 0) {
    return {
      ...common,
      label: 'Needs attention',
      tone: 'warning',
      phase: 'attention',
      detail: 'Collection needs attention. The latest available data is ready to explore.',
    };
  }
  const evidence = freshnessEvidence(enabledSources);
  if (evidence === 'inactive') {
    return {
      ...common,
      label: 'No active source',
      tone: 'warning',
      phase: 'inactive',
      detail:
        'No collection source with detected input is enabled. Open Sources to set one up. Your saved data remains available.',
    };
  }
  if (evidence === 'unproven') {
    return {
      ...common,
      label: 'Not collected yet',
      tone: 'info',
      phase: 'waiting',
      detail:
        'No session source has finished a successful collection since the usage engine started. Your saved data remains available.',
    };
  }
  return {
    ...common,
    label: 'Up to date',
    tone: 'ok',
    phase: 'current',
    detail: 'The report includes the latest collected data. Collection runs automatically.',
  };
};
