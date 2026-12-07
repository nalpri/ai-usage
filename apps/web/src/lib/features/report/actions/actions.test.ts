import { describe, expect, test } from 'bun:test';
import { dashboardSearchDefaultsFor } from '../../../foundation/dashboard/dashboard-search';
import { campaignRenameMutation, campaignResetMutation, preserveCampaignFilterIdentity } from './campaign';
import { projectGroupsAfterWarningCleanup, saveProjectGroupsAtRevision } from './project';
import { copyExactBreakdownUrl, exportVisibleBreakdown, type SharingEnvironment } from './sharing';

const environment = (overrides: Partial<SharingEnvironment> = {}) => {
  const copied: string[] = [];
  const downloaded: { csv: string; filename: string }[] = [];
  const value: SharingEnvironment = {
    copyText: (text) => {
      copied.push(text);
      return Promise.resolve();
    },
    currentUrl: () => 'https://example.test/report?tab=models&provider=openai',
    download: (file) => {
      downloaded.push(file);
    },
    ...overrides,
  };
  return { copied, downloaded, value };
};

describe('P8 report actions', () => {
  test('copies the exact current URL and reports clipboard failures', async () => {
    const success = environment();
    expect(await copyExactBreakdownUrl(success.value)).toEqual({ message: 'Link copied', tone: 'success' });
    expect(success.copied).toEqual(['https://example.test/report?tab=models&provider=openai']);

    const failure = environment({
      copyText: () => Promise.reject(new Error('denied')),
    });
    expect(await copyExactBreakdownUrl(failure.value)).toEqual({
      message: 'Could not copy link',
      tone: 'error',
    });
  });

  test('downloads only the export produced by the visible breakdown and reports failures', async () => {
    const success = environment();
    const file = { csv: 'label,value\nOpenAI,1\n', filename: 'models.csv' };
    expect(await exportVisibleBreakdown(async () => file, success.value)).toEqual({
      message: 'CSV download started',
      tone: 'success',
    });
    expect(success.downloaded).toEqual([file]);

    const failure = environment({
      download: () => {
        throw new Error('blocked');
      },
    });
    expect(await exportVisibleBreakdown(async () => file, failure.value)).toEqual({
      message: 'Could not export CSV',
      tone: 'error',
    });
  });

  test('uses canonical campaign mutations without replacing campaign filter identity', () => {
    expect(campaignRenameMutation('campaign-key', '  New label  ')).toEqual({
      campaignKey: 'campaign-key',
      label: 'New label',
    });
    expect(campaignResetMutation('campaign-key')).toEqual({ campaignKey: 'campaign-key', label: null });
    const search = {
      ...dashboardSearchDefaultsFor('cost'),
      filters: { campaign: 'campaign-key' },
    };
    expect(preserveCampaignFilterIdentity(search, 'campaign-key').filters.campaign).toBe('campaign-key');
  });

  test('cleans project warnings and preserves the exact served revision', async () => {
    const groups = [
      {
        id: 'group-a',
        name: 'Group A',
        sources: [
          { machineId: 'machine-a', project: '/workspace/a' },
          { machineId: 'machine-a', project: '/workspace/b' },
        ],
      },
    ];
    const partial = projectGroupsAfterWarningCleanup(groups, {
      groupId: 'group-a',
      harness: 'claude-code',
      message: 'One selector is stale.',
      reason: 'partial-group',
      selectors: [{ machineId: 'machine-a', project: '/workspace/a' }],
    });
    expect(partial).toEqual([
      {
        id: 'group-a',
        name: 'Group A',
        sources: [{ machineId: 'machine-a', project: '/workspace/b' }],
      },
    ]);
    expect(
      projectGroupsAfterWarningCleanup(groups, {
        groupId: 'group-a',
        harness: 'claude-code',
        message: 'The group is unmatched.',
        reason: 'unmatched-group',
        selectors: [{ machineId: 'machine-a', project: '/workspace/a' }],
      }),
    ).toEqual([]);

    const saved: string[] = [];
    await saveProjectGroupsAtRevision(
      partial,
      'revision-a',
      () => ({ kind: 'read', revision: 'revision-a' }),
      (_next, revision) => {
        saved.push(revision);
        return Promise.resolve();
      },
    );
    expect(saved).toEqual(['revision-a']);
    await expect(
      saveProjectGroupsAtRevision(
        partial,
        'revision-a',
        () => ({ kind: 'read', revision: 'revision-b' }),
        () => Promise.resolve(),
      ),
    ).rejects.toThrow('The report changed before project groups could be saved.');
    await expect(
      saveProjectGroupsAtRevision(
        partial,
        'revision-a',
        () => ({ kind: 'not-read-again' }),
        () => Promise.reject(new Error('a save from unread groups must not run')),
      ),
    ).rejects.toThrow('Project groups can be saved again once the report has been read again.');
    // Each refusal names only the way out the reader can take in that state.
    await expect(
      saveProjectGroupsAtRevision(
        partial,
        'revision-a',
        () => ({ detailOpen: true, kind: 'older-than-publication' }),
        () => Promise.reject(new Error('a save from groups older than the publication must not run')),
      ),
    ).rejects.toThrow(
      new Error('Project groups can be saved once the report shows the new data: close the session detail.'),
    );
    await expect(
      saveProjectGroupsAtRevision(
        partial,
        'revision-a',
        () => ({ detailOpen: false, kind: 'older-than-publication' }),
        () => Promise.reject(new Error('a save from groups older than the publication must not run')),
      ),
    ).rejects.toThrow(
      new Error('Project groups can be saved once the report shows the new data: apply the new session data.'),
    );
  });
});
