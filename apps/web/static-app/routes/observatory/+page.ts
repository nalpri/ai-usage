import { error } from '@sveltejs/kit';
import { loadObservatoryPage, type ObservatoryPageData } from '#lib/features/observatory/observatory-load.ts';
import { ReportBootstrapUnavailableError } from '#lib/features/report/core/report-bootstrap.ts';
import { createBrowserWebRpcClient } from '../../rpc-client.ts';

/** The only page whose server load has no deferred form: it asks for its data here, as the server does there. */
export const load = async ({ url }: { readonly url: URL }): Promise<ObservatoryPageData> => {
  try {
    return await loadObservatoryPage({ rpc: createBrowserWebRpcClient(), url: new URL(url.href) }, 'live');
  } catch (cause) {
    if (cause instanceof ReportBootstrapUnavailableError) {
      error(503, cause.message);
    }
    throw cause;
  }
};
