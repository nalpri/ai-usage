import type { Alteration } from '../replay/alterations';

/** Short enough to watch several polls, long enough for a crowded machine to keep to it. */
export const SHORT_CADENCE_MS = 2500;

const QUOTA_SOURCE = `
    defaultEnabled: true,
    group: 'provider-usage',
    id: 'codex.usage-limits',`;

/** No fault: it makes the source that is watched due every few seconds instead of every five minutes. */
export const SHORT_CADENCE: Alteration = {
  file: 'packages/report-core/src/source-control.ts',
  from: `    cadenceMs: fiveMinutesMs,${QUOTA_SOURCE}`,
  to: `    cadenceMs: ${SHORT_CADENCE_MS},${QUOTA_SOURCE}`,
};

/** The third time it waits twice as long, and nothing else tells. */
export const SKIPPED_POLL: Alteration = {
  file: 'packages/usage-engine-runtime/src/source-control.ts',
  from: 'currentTime + Duration.toMillis(source.cadence));',
  to: `currentTime + Duration.toMillis(source.cadence) *
        (sourceId === 'codex.usage-limits' && (globalThis.verificationPolls = (globalThis.verificationPolls ?? 0) + 1) === 3 ? 2 : 1));`,
};

/** A report is written again although nothing in it changed. */
export const EXTRA_PUBLICATION: Alteration = {
  file: 'packages/usage-store/src/served-report-store.ts',
  from: 'if (current && unchangedByGenerations) {',
  to: 'if (current && unchangedByGenerations && false) {',
};
