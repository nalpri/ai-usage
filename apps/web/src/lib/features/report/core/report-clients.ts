import type { WebContractClient } from '@ai-usage/web-contract';
import type { RuntimeMode } from '../../../foundation/runtime-mode';
import { createReportClient, type ReportClient } from '../../../rpc/report-client';
import { createSessionClientAdapter, type SessionClientAdapter } from '../../../rpc/session-client';
import { ssrUnavailableClient } from '../../../rpc/ssr-placeholder';
import { SyntheticReportUnavailableError } from './report-errors';
import { LIVE_REPORT_MODE_PRESENTATION, type ReportModePresentation } from './report-view-model';

export interface ReportClients {
  readonly presentation: ReportModePresentation;
  readonly reportClient: ReportClient;
  readonly sessionClient: SessionClientAdapter;
}

export type SyntheticReportRuntime = (
  mode: 'demo' | 'e2e',
  publicationRevision: () => string | undefined,
  rpc: WebContractClient | undefined,
) => { readonly client: () => WebContractClient; readonly presentation: ReportModePresentation };

export const createReportClients = (options: {
  readonly mode: RuntimeMode;
  readonly publicationRevision: () => string | undefined;
  readonly browser: boolean;
  readonly rpc: WebContractClient | undefined;
  readonly synthetic?: SyntheticReportRuntime | undefined;
}): ReportClients => {
  const { mode, publicationRevision, rpc } = options;
  if (mode !== 'live' && !options.synthetic) {
    throw new SyntheticReportUnavailableError(mode);
  }
  const runtime = mode === 'live' ? undefined : options.synthetic?.(mode, publicationRevision, rpc);
  const presentation = runtime?.presentation ?? LIVE_REPORT_MODE_PRESENTATION;
  if (!options.browser) {
    return {
      presentation,
      reportClient: ssrUnavailableClient<ReportClient>('report'),
      sessionClient: ssrUnavailableClient<SessionClientAdapter>('session'),
    };
  }
  const client = runtime ? runtime.client() : rpc;
  if (!client) {
    throw new Error('The shared browser RPC context is unavailable.');
  }
  return {
    presentation,
    reportClient: createReportClient(client),
    sessionClient: createSessionClientAdapter(client.session),
  };
};
