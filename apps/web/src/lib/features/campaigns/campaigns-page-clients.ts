import type { WebContractClient } from '@ai-usage/web-contract';
import { createReportClient } from '../../rpc/report-client';
import { createSessionClientAdapter } from '../../rpc/session-client';
import { createSessionLaunchesClient } from '../../rpc/session-launches-client';
import { ssrUnavailableClient } from '../../rpc/ssr-placeholder';
import type { CampaignsPageData } from './campaigns-load';
import { createSyntheticCampaignClient, createSyntheticLaunchesClient } from './campaigns-synthetic';

/**
 * The page's report, session and launches clients: the browser RPC adapters, named placeholders while rendering
 * on the server or without an RPC context, and the synthetic session and launches clients outside live mode.
 */
export const campaignPageClientsFor = (input: {
  readonly browser: boolean;
  readonly mode: CampaignsPageData['mode'];
  readonly rpc: WebContractClient | undefined;
}) => {
  const { browser, mode, rpc } = input;
  const report =
    browser && rpc
      ? createReportClient(rpc)
      : ssrUnavailableClient<ReturnType<typeof createReportClient>>('campaigns report');
  if (mode !== 'live') {
    return { launches: createSyntheticLaunchesClient(), report, session: createSyntheticCampaignClient() };
  }
  const session =
    browser && rpc
      ? createSessionClientAdapter(rpc.session)
      : ssrUnavailableClient<ReturnType<typeof createSessionClientAdapter>>('campaigns session');
  const launches =
    browser && rpc
      ? createSessionLaunchesClient(rpc.session)
      : ssrUnavailableClient<ReturnType<typeof createSessionLaunchesClient>>('campaigns launches');
  return { launches, report, session };
};
