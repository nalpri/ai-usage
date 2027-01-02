import {
  enrichSessionPresentationRow,
  projectSessionCampaignChildren,
  projectSessionLookup,
  projectSessionNeighbors,
  projectSessionPage,
} from '@ai-usage/report-core/session-query';
import { campaignMapFixtureLaunches, campaignMapFixtureRows } from '../../foundation/campaign-map-fixture';
import type { SessionClientAdapter } from '../../rpc/session-client';
import type { SessionLaunchesClient } from '../../rpc/session-launches-client';
import { campaignReplayFixture } from './campaign-replay-fixture';

export const createSyntheticLaunchesClient = (): SessionLaunchesClient => ({
  launches: ({ harnessKey, parentSourceSessionIds }) => {
    const launches =
      harnessKey === 'codex'
        ? campaignMapFixtureLaunches.filter((launch) => parentSourceSessionIds.includes(launch.parentSourceSessionId))
        : [];
    return Promise.resolve({
      incomplete: false,
      launches,
      parents: [...new Set(launches.map((launch) => launch.parentSourceSessionId))].map((sourceSessionId) => ({
        complete: true,
        sourceSessionId,
      })),
    });
  },
});

export const createSyntheticCampaignClient = (): SessionClientAdapter => ({
  campaignChildren: (request) => {
    const data = projectSessionCampaignChildren(campaignMapFixtureRows, request);
    return Promise.resolve({ data, ok: true, requestFingerprint: data.requestFingerprint, revision: data.revision });
  },
  detail: (request) => {
    const row = campaignMapFixtureRows.find(
      (candidate) => enrichSessionPresentationRow(candidate).rowId === request.rowId,
    );
    return Promise.resolve(
      row?.source?.sourceSessionId === 'forecast-root'
        ? campaignReplayFixture(request.revision)
        : {
            message: 'Session analysis is unavailable for this synthetic session.',
            reason: 'unsupported',
            status: 'unavailable',
          },
    );
  },
  lookup: (request) => {
    const data = projectSessionLookup(campaignMapFixtureRows, request);
    return Promise.resolve({ data, ok: true, requestFingerprint: data.requestFingerprint, revision: data.revision });
  },
  neighbors: (request) => {
    const data = projectSessionNeighbors(campaignMapFixtureRows, request);
    return Promise.resolve({ data, ok: true, requestFingerprint: data.requestFingerprint, revision: data.revision });
  },
  page: (request) => {
    const data = projectSessionPage(campaignMapFixtureRows, request);
    return Promise.resolve({ data, ok: true, requestFingerprint: data.requestFingerprint, revision: data.revision });
  },
  vcs: () => Promise.reject(new Error('VCS resolution is unavailable for synthetic campaigns.')),
});
