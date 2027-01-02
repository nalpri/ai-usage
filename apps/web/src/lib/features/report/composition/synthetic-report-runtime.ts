import { dev } from '$app/env';
import type { SyntheticReportRuntime } from '../core/report-clients';
import { createSyntheticReportRuntime } from './focused-report-e2e-fixture';

/**
 * The report on made-up data, which only the development server has: the build-time `dev` keeps the fixture data and its
 * in-memory client out of production. The build of the static demo puts a module of its own in the place of this one.
 */
export const syntheticReportRuntime: SyntheticReportRuntime | undefined = dev
  ? createSyntheticReportRuntime
  : undefined;
