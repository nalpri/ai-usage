import { describe, expect, test } from 'bun:test';
import { createWebRpcClient } from '../../../rpc/client';
import { createSyntheticReportRuntime } from '../composition/focused-report-e2e-fixture';
import { createReportClients } from './report-clients';

const blocked = () => {
  let calls = 0;
  const rpc = createWebRpcClient({
    fetch: () => {
      calls += 1;
      return Promise.reject(new Error('No network'));
    },
    url: 'http://report.invalid/rpc',
  });
  return { calls: () => calls, rpc };
};

describe('report client selection', () => {
  test.each(['demo', 'e2e'] as const)(
    '%s reads the bootstrap locally and respects the publication mode',
    async (mode) => {
      const network = blocked();
      let revision: string | undefined;
      const clients = createReportClients({
        browser: true,
        mode,
        publicationRevision: () => revision,
        rpc: network.rpc,
        synthetic: createSyntheticReportRuntime,
      });
      const read = clients.reportClient.getReportRevisionBootstrap;
      expect(await read()).toMatchObject({ manifest: { revision: `synthetic-${mode}` } });
      expect(await clients.reportClient.getFocusedReportSupport({ revision: `synthetic-${mode}` })).toMatchObject({
        ok: true,
      });
      revision = 'next-publication';
      expect(await read()).toMatchObject({ manifest: { revision: mode === 'demo' ? 'synthetic-demo' : revision } });
      expect(clients.presentation.providerStatus).toBe(mode === 'e2e');
      expect(network.calls()).toBe(0);
    },
  );

  test('a remounted report can use cached revisions and labels only in the same browser runtime', async () => {
    const { rpc } = blocked();
    const open = (browserRpc: typeof rpc) =>
      createReportClients({
        browser: true,
        mode: 'demo',
        rpc: browserRpc,
        publicationRevision: () => undefined,
        synthetic: createSyntheticReportRuntime,
      });
    const first = open(rpc);
    const rename = { campaignKey: 'fixture-machine:codex:campaign-root', label: 'Edited' };
    await first.reportClient.getReportRevisionBootstrap();
    await first.reportClient.setCampaignLabelOverride(rename);
    const returned = open(rpc);
    expect((await returned.reportClient.getFocusedReportSupport({ revision: 'synthetic-demo' })).ok).toBe(true);
    expect((await returned.reportClient.getCampaignLabelOverrides()).campaignLabelOverrides).toEqual([rename]);
    expect((await open(blocked().rpc).reportClient.getCampaignLabelOverrides()).campaignLabelOverrides).toEqual([]);
  });

  test('uses the shared browser RPC only in live mode and refuses server reads', async () => {
    const network = blocked();
    const options = { mode: 'live', publicationRevision: () => undefined, rpc: network.rpc } as const;
    const ssr = createReportClients({ ...options, browser: false });
    await expect(ssr.reportClient.getReportRevisionBootstrap()).rejects.toThrow('SSR');
    expect(network.calls()).toBe(0);
    const live = createReportClients({ ...options, browser: true });
    await expect(live.reportClient.getReportRevisionBootstrap()).rejects.toThrow();
    expect(network.calls()).toBe(1);
  });

  test('refuses synthetic modes when the production bundle omits their runtime', () => {
    expect(() =>
      createReportClients({ browser: true, mode: 'demo', publicationRevision: () => undefined, rpc: blocked().rpc }),
    ).toThrow('development server');
  });
});
