import type { ReportActivityRangeResult } from '@ai-usage/web-contract/report';
import type { RuntimeMode } from '../lib/foundation/runtime-mode';
import { getServerRuntimeMode } from './runtime-mode.server';

export type ReportActivityRangeReader = (options?: {
  readonly signal?: AbortSignal;
}) => Promise<ReportActivityRangeResult>;

const loadLiveReportActivityRangeReader = async (): Promise<ReportActivityRangeReader> => {
  const { getReportActivityRangeForServer } = await import('./report-payload.server');
  return (options) => getReportActivityRangeForServer(undefined, undefined, options);
};

/**
 * The shell's activity range by runtime mode: demo exposes none (every `/rpc` path is a 404 there), e2e
 * a deterministic fixture derived from the e2e report payload, live the query-only store read.
 */
export const resolveReportActivityRangeForServer = async (
  mode: RuntimeMode = getServerRuntimeMode(),
  loadLiveReader: () => Promise<ReportActivityRangeReader> = loadLiveReportActivityRangeReader,
  options: { readonly signal?: AbortSignal } = {},
): Promise<ReportActivityRangeResult> => {
  options.signal?.throwIfAborted();
  if (mode === 'demo') {
    const { assertOutsideDemo } = await import('./demo-boundary.server');
    assertOutsideDemo(mode);
    throw new Error('Demo mode does not expose the activity range.');
  }
  if (mode === 'e2e') {
    const { createE2EReportActivityRangeFixture } = await import(
      '../lib/features/report/composition/report-activity-range-e2e-fixture'
    );
    return { ok: true, range: createE2EReportActivityRangeFixture() };
  }
  const readLive = await loadLiveReader();
  const result = await readLive(options);
  options.signal?.throwIfAborted();
  return result;
};
