/**
 * A Work task's volume as the task list and the task summary show it (plan 150, ADR 0117). Its own module because
 * `work-thread-model.ts` is over the file-size cap. It reads one task's served volume and never adds two tasks'
 * volumes: a session may belong to several tasks.
 */
import type { WorkThreadVolume } from '@ai-usage/report-core/work-thread-view';
import { fmtMoney, fmtNum } from '../../../foundation/presentation/format';
import {
  type ApiValueMarkerFact,
  aggregateApiValueMarkerFacts,
  aggregateApiValuePresentation,
  noMeasuredSession,
  sessionsWithoutTokenCountersLabel,
} from '../../../foundation/presentation/report-value';

export interface WorkThreadVolumePresentation {
  /** Each gap other than missing counters, as the provenance marker beside the value names it. */
  readonly facts: readonly ApiValueMarkerFact[];
  /** The figure: `$x`, `≥ $x`, `—`, or "Usage not measured" when no session of the task could be read. */
  readonly label: string;
  /** "N of M sessions without token counters" (ADR 0118), or `null` when every session has counters. */
  readonly mention: string | null;
  /** The words the line shows: the figure and "API value", or "Usage not measured" alone. */
  readonly text: string;
}

const NOT_MEASURED = 'Usage not measured';

const UNREAD_LABEL = 'Sessions not read';

/** The read did not reach every session of the task: a read bound, or a link without exactly one served row. */
const unreadFact: ApiValueMarkerFact = {
  description:
    'Some sessions of this task were not reached by the read (a read bound, or a link that does not resolve to one served row): the API value is a lower bound.',
  label: UNREAD_LABEL,
  severity: 'warning',
};

/** No session of the task was read, so no value is shown: the fact speaks of no lower bound. */
const noneReadFact: ApiValueMarkerFact = {
  description: "None of this task's sessions could be read, so its usage is not measured.",
  label: UNREAD_LABEL,
  severity: 'warning',
};

const partialRowsFact = (sessions: number): ApiValueMarkerFact => ({
  description: `${fmtNum(sessions)} ${sessions === 1 ? 'session' : 'sessions'} of this task recorded ${sessions === 1 ? 'its' : 'their'} token counters only in part: the API value is a lower bound.`,
  label: 'Partial session counters',
  severity: 'warning',
});

const rootOwnedFact = (sessions: number): ApiValueMarkerFact => ({
  description: `${fmtNum(sessions)} Codex ${sessions === 1 ? 'fork' : 'forks'} of this task ${sessions === 1 ? 'records its usage in its' : 'record their usage in their'} root session, which the API value already counts.`,
  label: 'Codex forks counted in their root',
  severity: 'info',
});

const factsOf = (volume: WorkThreadVolume): readonly ApiValueMarkerFact[] => [
  ...(volume.incomplete ? [unreadFact] : []),
  ...(volume.partialSessions > 0 ? [partialRowsFact(volume.partialSessions)] : []),
  ...aggregateApiValueMarkerFacts(volume.apiValue),
  ...(volume.rootOwnedSessions > 0 ? [rootOwnedFact(volume.rootOwnedSessions)] : []),
];

/**
 * The figure. "≥" marks tokens without a price, bounded or unread evidence, or a session whose counters are partial;
 * a lower bound whose known part is zero reads "—", and so does a task none of whose sessions has counters. Sessions
 * without counters never make a lower bound by themselves: the mention names them (ADR 0118).
 */
const labelOf = (volume: WorkThreadVolume, sessions: number): string => {
  if (noMeasuredSession(volume.unmeasuredSessions, sessions)) {
    return '—';
  }
  const priced = aggregateApiValuePresentation(volume.apiValue);
  if (priced.status !== 'exact') {
    return priced.label;
  }
  if (!(volume.incomplete || volume.partialSessions > 0)) {
    return priced.label;
  }
  if (volume.apiValue.knownCost > 0) {
    return `≥ ${fmtMoney(volume.apiValue.knownCost)}`;
  }
  return '—';
};

/**
 * `null` for a task with no session and nothing unread: there is no volume to state. A task none of whose sessions
 * could be read is "Usage not measured", never a zero.
 */
export const workThreadVolumePresentation = (volume: WorkThreadVolume): WorkThreadVolumePresentation | null => {
  const sessions = volume.measuredSessions + volume.rootOwnedSessions + volume.unmeasuredSessions;
  if (sessions === 0) {
    if (!volume.incomplete) {
      return null;
    }
    return { facts: [noneReadFact], label: NOT_MEASURED, mention: null, text: NOT_MEASURED };
  }
  const label = labelOf(volume, sessions);
  return {
    facts: factsOf(volume),
    label,
    mention: sessionsWithoutTokenCountersLabel(volume.unmeasuredSessions, sessions),
    text: `${label} API value`,
  };
};
