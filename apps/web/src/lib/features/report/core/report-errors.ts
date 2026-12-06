import type { ReportUnavailableReason } from '@ai-usage/web-contract/report';

const reportUnavailableSentences: Readonly<Record<ReportUnavailableReason, string>> = {
  'no-publication': 'The usage engine has not published a report yet. It appears after the first collection finishes.',
  'no-store': 'No usage store exists yet. The report appears after the usage engine has collected once.',
  'read-failed': 'Report data is temporarily unavailable.',
  'store-busy': 'The usage store is busy. Retry in a moment.',
  'store-corrupt': 'The usage store could not be read safely.',
  'store-newer': 'The usage store was written by a newer version of ai-usage. Update this checkout, then restart.',
  'store-older':
    'The usage store needs an upgrade. Back up the store first (there is no downgrade path), then restart the usage engine; see docs/local-store-upgrade.md.',
};

/** The one sentence shown for each closed reason a report cannot be served. */
export const reportUnavailableCopy = (reason: ReportUnavailableReason): string => reportUnavailableSentences[reason];

export class ReportBootstrapUnavailableError extends Error {
  readonly status = 503;
  readonly reason: ReportUnavailableReason;

  constructor(reason: ReportUnavailableReason) {
    super(reportUnavailableCopy(reason));
    this.name = 'ReportBootstrapUnavailableError';
    this.reason = reason;
  }
}

/**
 * Demo and e2e reports run on the Vite development server only (`tools/run-web-demo.ts`,
 * `playwright.config.ts`). A production build compiles the synthetic destination and its fixtures
 * out of the bundle, so a production server started in a synthetic mode refuses the report rather
 * than rendering a report it no longer contains.
 */
export class SyntheticReportUnavailableError extends Error {
  readonly status = 500;

  constructor(mode: 'demo' | 'e2e') {
    super(`The ${mode} report runs on the development server only; a production build serves the live report.`);
    this.name = 'SyntheticReportUnavailableError';
  }
}

/** A sanitized failure returned by a report read, as distinct from a local invariant defect. */
export class ReportReadUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReportReadUnavailableError';
  }
}
