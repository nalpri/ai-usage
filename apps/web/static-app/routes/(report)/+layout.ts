import { deferredLiveReportQueryState } from '#lib/features/report/core/report-bootstrap.ts';
import { load as currentLoad } from '../../../src/routes/(report)/+layout.ts';
import type { LayoutLoad } from '../../../src/routes/(report)/$types';

export const load: LayoutLoad = (event) =>
  currentLoad({ ...event, data: { reportQueryState: deferredLiveReportQueryState() } });
