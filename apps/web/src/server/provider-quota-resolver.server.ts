import {
  type ProviderQuotaHistoryRequest,
  type ProviderQuotaHistoryResult,
  parseProviderQuotaHistoryRequest,
} from '@ai-usage/report-core/provider-quota';
import type { RuntimeMode } from '../lib/foundation/runtime-mode';
import { getProviderQuotaHistoryForServer, type ProviderQuotaHistoryReader } from './provider-quota.server';
import { getServerRuntimeMode } from './runtime-mode.server';

export const resolveProviderQuotaHistoryForServer = async (
  request: ProviderQuotaHistoryRequest,
  mode: RuntimeMode = getServerRuntimeMode(),
  loadLiveReader?: () => Promise<ProviderQuotaHistoryReader>,
  options: { readonly signal?: AbortSignal } = {},
): Promise<ProviderQuotaHistoryResult> => {
  options.signal?.throwIfAborted();
  if (mode === 'live') {
    return getProviderQuotaHistoryForServer(request, options, loadLiveReader);
  }

  parseProviderQuotaHistoryRequest(request);
  if (mode === 'demo') {
    const { assertOutsideDemo } = await import('./demo-boundary.server');
    assertOutsideDemo(mode);
    throw new Error('Demo mode does not expose provider quota history.');
  }
  const { createE2EProviderQuotaHistoryFixture } = await import(
    '../lib/features/report/composition/provider-quota-e2e-fixture'
  );
  return createE2EProviderQuotaHistoryFixture();
};
