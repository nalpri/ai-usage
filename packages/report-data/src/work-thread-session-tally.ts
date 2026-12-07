/**
 * The sessions a Work task row counts, and their volume, computed over one resolved set so the counts
 * and the value describe the same sessions (plan 150). Its own module because no existing one fits:
 * `work-thread-assembly.ts` sits at the file-size cap; report-core cannot see the store's
 * `WorkThreadSessionEvidence` or the episode keys (it does not depend on usage-store); and
 * `work-thread-read.ts` is the store-reading half, not the pure half the synthetic runtime shares.
 * Internal to report-data: no package export.
 */
import { sessionLinkKey, type WorkThreadLink } from '@ai-usage/report-core/work-thread';
import {
  type WorkThreadEpisode,
  type WorkThreadVolume,
  workThreadVolumeOf,
} from '@ai-usage/report-core/work-thread-view';
import type { WorkThreadSessionEvidence } from '@ai-usage/usage-store/reader';

type EvidenceSession = WorkThreadSessionEvidence['sessions'][number];

/** The link key of an evidence session, as the task's links and episodes name it. */
export const keyOf = (session: EvidenceSession): string =>
  sessionLinkKey({
    harness: session.harness,
    machineId: session.member.machineId,
    sessionId: session.member.sourceSessionId,
  });

/**
 * Campaigns whose root was read with a non-classifier member count above the non-classifier sessions the
 * evidence holds: both sides count the same population, so a classifier read never hides an unread member.
 */
const hasCampaignShortfall = (sessions: readonly EvidenceSession[]): boolean => {
  const read = new Map<string, number>();
  for (const { campaign, member } of sessions) {
    if (campaign !== null && member.origin !== 'classifier') {
      read.set(campaign.key, (read.get(campaign.key) ?? 0) + 1);
    }
  }
  return sessions.some(
    ({ campaign }) =>
      campaign?.root === true &&
      campaign.shownMembers !== null &&
      campaign.shownMembers > (read.get(campaign.key) ?? 0),
  );
};

/** Campaign keys whose root is a measured session of the task: their root-owned forks are covered. */
const measuredCampaignRoots = (sessions: readonly EvidenceSession[]): ReadonlySet<string> =>
  new Set(
    sessions.flatMap(({ campaign, volume }) =>
      campaign?.root === true && volume !== null && !volume.usageUnavailable ? [campaign.key] : [],
    ),
  );

export interface WorkThreadSessionTally {
  readonly delegatedSessionCount: number;
  readonly sessionCount: number;
  /** Usage of exactly the `sessionCount + delegatedSessionCount` sessions. */
  readonly volume: WorkThreadVolume;
}

export const workThreadSessionTallyOf = (input: {
  readonly delegatedKeys: ReadonlySet<string>;
  readonly episodes: readonly WorkThreadEpisode[];
  readonly evidence: WorkThreadSessionEvidence;
  readonly links: readonly WorkThreadLink[];
  /** Episodes the assembly dropped or bounded out. */
  readonly omitted: boolean;
}): WorkThreadSessionTally => {
  const { delegatedKeys, episodes, evidence, links, omitted } = input;
  const linked = new Set(links.filter((link) => link.kind === 'session').map((link) => link.key));
  const resolved = new Set<string>();
  const pending = [...episodes];
  while (pending.length > 0) {
    const episode = pending.pop();
    if (episode === undefined || resolved.has(episode.linkKey)) {
      continue;
    }
    resolved.add(episode.linkKey);
    pending.push(...episode.children);
  }
  const sessionCount = [...resolved].filter((key) => linked.has(key) && !delegatedKeys.has(key)).length;
  const measuredRoots = measuredCampaignRoots(evidence.sessions);
  const counted = evidence.sessions.filter((session) => resolved.has(keyOf(session)));
  return {
    sessionCount,
    delegatedSessionCount: resolved.size - sessionCount,
    volume: workThreadVolumeOf({
      incomplete: evidence.truncated || omitted || hasCampaignShortfall(evidence.sessions),
      sessions: counted.map(({ campaign, volume }) => ({
        rootMeasuredInTask: campaign !== null && measuredRoots.has(campaign.key),
        volume,
      })),
    }),
  };
};
