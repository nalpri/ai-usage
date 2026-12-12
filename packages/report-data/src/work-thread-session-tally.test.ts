import { describe, expect, test } from 'bun:test';
import { parseCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { apiPriceMeasurement, combineApiPriceMeasurements } from '@ai-usage/report-core/provenance';
import { sessionLinkKey, type WorkThreadLink } from '@ai-usage/report-core/work-thread';
import type { WorkThreadEpisode, WorkThreadSessionVolume } from '@ai-usage/report-core/work-thread-view';
import type { WorkThreadSessionEvidence } from '@ai-usage/usage-store/reader';
import { workThreadSessionTallyOf } from './work-thread-session-tally';

type Session = WorkThreadSessionEvidence['sessions'][number];
const MACHINE = 'tally-machine';
const THREAD = '15000000-0000-4000-8000-000000000001';
const AT = parseCanonicalInstant('2026-10-24T10:00:00.000Z');
const keyOf = (id: string, harness = 'codex') => sessionLinkKey({ harness, machineId: MACHINE, sessionId: id });

const priced = (knownCost: number, overrides: Partial<WorkThreadSessionVolume> = {}): WorkThreadSessionVolume => ({
  apiValue: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost }),
  partial: false,
  rootOwnedCandidate: false,
  usageUnavailable: false,
  ...overrides,
});
const rootOwned = (): WorkThreadSessionVolume => priced(0, { rootOwnedCandidate: true, usageUnavailable: true });

const session = (
  id: string,
  volume: WorkThreadSessionVolume | null,
  campaign: Session['campaign'],
  parent: string | null = null,
): Session => ({
  campaign,
  desktop: null,
  firstPrompt: null,
  harness: 'codex',
  member: {
    activeAt: null,
    branch: null,
    campaignRoot: campaign?.root ?? false,
    checkoutPath: null,
    delegatedSessions: [],
    delegatedSessionsTruncated: false,
    durationMs: null,
    machineId: MACHINE,
    origin: parent === null ? 'human' : 'subagent',
    parentSourceSessionId: parent,
    projectLabel: 'Tally',
    rowId: `row-${id}`,
    sourceSessionId: id,
    startedAt: AT,
    title: id,
  },
  volume,
});
const root = (key: string, shownMembers: number) => ({ key, root: true, shownMembers });
const member = (key: string) => ({ key, root: false, shownMembers: null });

const episode = (id: string, children: readonly WorkThreadEpisode[] = []): WorkThreadEpisode => ({
  activeMs: null,
  children,
  endedAt: null,
  firstPrompt: null,
  harness: 'codex',
  lastInstruction: null,
  launchedBy: null,
  linkKey: keyOf(id),
  machineId: MACHINE,
  nativeRequests: [],
  origin: null,
  projectLabel: null,
  question: null,
  result: null,
  resume: { kind: 'none', reason: 'Not resumable in this fixture.' },
  running: null,
  sourceSessionId: id,
  spanMs: null,
  startedAt: AT,
  title: null,
});
const link = (id: string): WorkThreadLink => ({
  createdAt: AT,
  detachedAt: null,
  key: keyOf(id),
  kind: 'session',
  linkId: crypto.randomUUID(),
  provenance: 'user',
  threadId: THREAD,
});

const tally = (
  sessions: readonly Session[],
  episodes: readonly WorkThreadEpisode[],
  options: { readonly omitted?: boolean; readonly truncated?: boolean; readonly links?: readonly string[] } = {},
) =>
  workThreadSessionTallyOf({
    delegatedKeys: new Set(),
    episodes,
    evidence: {
      branchCheckouts: [],
      branchSessionLinks: [],
      generatedAt: null,
      revision: null,
      sessions,
      truncated: options.truncated ?? false,
    },
    links: (options.links ?? episodes.map((item) => item.sourceSessionId)).map(link),
    omitted: options.omitted ?? false,
  });

describe('work thread session tally', () => {
  test('counts and sums the same resolved sessions, root and children', () => {
    const sessions = [
      session('root', priced(2), root('campaign', 3)),
      session('child-a', priced(0.5), member('campaign'), 'root'),
      session('child-b', priced(0.25), member('campaign'), 'root'),
    ];
    const result = tally(sessions, [episode('root', [episode('child-a'), episode('child-b')])]);
    expect(result).toEqual({
      delegatedSessionCount: 2,
      sessionCount: 1,
      volume: {
        apiValue: combineApiPriceMeasurements(sessions.flatMap((item) => (item.volume ? [item.volume.apiValue] : []))),
        coverage: 'complete',
        incomplete: false,
        measuredSessions: 3,
        partialSessions: 0,
        rootOwnedSessions: 0,
        unmeasuredSessions: 0,
      },
    });
  });

  test('an evidence session outside the resolved episodes is neither counted nor summed', () => {
    const result = tally(
      [session('root', priced(2), root('a', 1)), session('stray', priced(9), root('b', 1))],
      [episode('root')],
    );
    expect(result).toMatchObject({ sessionCount: 1, delegatedSessionCount: 0 });
    expect(result.volume).toMatchObject({ apiValue: priced(2).apiValue, measuredSessions: 1 });
  });

  test('a campaign root with more shown members than the evidence read makes the task partial', () => {
    const result = tally(
      [session('root', priced(2), root('campaign', 3)), session('child', priced(1), member('campaign'), 'root')],
      [episode('root', [episode('child')])],
    );
    expect(result.volume).toMatchObject({ coverage: 'partial', measuredSessions: 2, unmeasuredSessions: 0 });
    const exact = tally(
      [session('root', priced(2), root('campaign', 2)), session('child', priced(1), member('campaign'), 'root')],
      [episode('root', [episode('child')])],
    );
    expect(exact.volume.coverage).toBe('complete');
  });

  test('a classifier the evidence read does not stand in for an unread member of its campaign', () => {
    // Root, child and grandchild are the three shown members; the grandchild was never read.
    const guardian = session('guardian', priced(0.1), member('campaign'));
    const classifier = { ...guardian, member: { ...guardian.member, origin: 'classifier' } };
    const result = tally(
      [
        session('root', priced(2), root('campaign', 3)),
        session('child', priced(1), member('campaign'), 'root'),
        classifier,
      ],
      [episode('root', [episode('child')]), episode('guardian')],
    );
    expect(result.volume).toMatchObject({ coverage: 'partial', measuredSessions: 3 });
  });

  test('a root without a shown member count, or a session without a campaign, raises no shortfall', () => {
    const result = tally(
      [
        session('root', priced(2), { key: 'campaign', root: true, shownMembers: null }),
        session('other', priced(1), null),
      ],
      [episode('root'), episode('other')],
    );
    expect(result.volume.coverage).toBe('complete');
  });

  test.each([
    { cause: 'truncated evidence', options: { truncated: true } },
    { cause: 'omitted episodes', options: { omitted: true } },
  ])('$cause makes the task partial', ({ options }) => {
    const result = tally([session('root', priced(2), root('campaign', 1))], [episode('root')], options);
    expect(result.volume).toMatchObject({ coverage: 'partial', measuredSessions: 1, unmeasuredSessions: 0 });
  });

  test('a root-owned fork is covered when its campaign root is measured in the task', () => {
    const result = tally(
      [session('root', priced(2), root('campaign', 2)), session('fork', rootOwned(), member('campaign'), 'root')],
      [episode('root', [episode('fork')])],
    );
    expect(result.volume).toEqual({
      apiValue: priced(2).apiValue,
      coverage: 'complete',
      incomplete: false,
      measuredSessions: 1,
      partialSessions: 0,
      rootOwnedSessions: 1,
      unmeasuredSessions: 0,
    });
  });

  test.each([
    { cause: 'its root is not read', rootVolume: undefined },
    { cause: 'its root has no readable volume', rootVolume: null },
    { cause: 'its root has no usage either', rootVolume: priced(0, { usageUnavailable: true }) },
  ])('a root-owned fork is unmeasured when $cause', ({ rootVolume }) => {
    const fork = session('fork', rootOwned(), member('campaign'), 'root');
    const sessions = rootVolume === undefined ? [fork] : [session('root', rootVolume, root('campaign', 2)), fork];
    const episodes = rootVolume === undefined ? [episode('fork')] : [episode('root', [episode('fork')])];
    const result = tally(sessions, episodes, { links: [rootVolume === undefined ? 'fork' : 'root'] });
    expect(result.volume).toMatchObject({ coverage: 'partial', rootOwnedSessions: 0 });
    expect(result.volume.unmeasuredSessions).toBeGreaterThanOrEqual(1);
  });

  test('a measured root of another campaign does not cover a fork', () => {
    const result = tally(
      [session('root', priced(2), root('other-campaign', 1)), session('fork', rootOwned(), member('campaign'), 'root')],
      [episode('root', [episode('fork')])],
    );
    expect(result.volume).toMatchObject({ coverage: 'partial', rootOwnedSessions: 0, unmeasuredSessions: 1 });
  });
});
