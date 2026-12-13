import { type CreateQueryResult, createQuery } from '@tanstack/svelte-query';
import {
  type AvailableReportBootstrap,
  type ReportQueryClient,
  reportBootstrapQueryOptions,
} from '../../../query/options/report';

/** Uses the exact current-alias options hydrated by loadReportPageData. */
export const createHydratedReportBootstrapQuery = (
  client: ReportQueryClient,
  enabled: () => boolean,
): CreateQueryResult<AvailableReportBootstrap, Error> =>
  createQuery(() => reportBootstrapQueryOptions(client, { browser: enabled() }));
