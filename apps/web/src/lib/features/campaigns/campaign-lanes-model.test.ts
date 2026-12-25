import { describe, expect, test } from 'bun:test';
import { buildCampaignMap } from '@ai-usage/report-core/campaign-map';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import { MAX_SESSION_LAUNCH_QUERY_PARENTS, type SessionLaunch } from '@ai-usage/report-core/session-launch-query';
import { enrichSessionPresentationRow, sessionCampaignIdentityForRow } from '@ai-usage/report-core/session-query';
import { campaignMapFixtureLaunches, campaignMapFixtureRows } from '../../foundation/campaign-map-fixture';
import { laneConnectors, laneEvidence } from './campaign-lane-presentation';
import {
  buildCampaignLanes,
  type CampaignLane,
  type CampaignLaunchAnswer,
  campaignLanesWindow,
  campaignLaneTicks,
  campaignLaunchRequests,
  campaignReviewsKey,
} from './campaign-lanes-model';

const MACHINE = 'campaign-demo-machine';
const mainRows = campaignMapFixtureRows.filter((row) => row.source?.rootSourceSessionId === 'forecast-root');

const mapOf = (rows: readonly SerializedRow[]) => {
  const [root, ...children] = rows.map(enrichSessionPresentationRow);
  if (!root) {
    throw new Error('A campaign needs a root row');
  }
  return buildCampaignMap({
    campaignKey: sessionCampaignIdentityForRow(root).campaignKey,
    children,
    root,
    totalCount: rows.length,
  });
};

const answer = (
  launches: readonly SessionLaunch[],
  captured: readonly string[],
  asked: readonly string[] = mainRows.map((row) => row.source?.sourceSessionId ?? ''),
): CampaignLaunchAnswer => ({
  request: { harnessKey: 'codex', machineId: MACHINE, parentSourceSessionIds: asked },
  result: {
    incomplete: false,
    launches,
    parents: captured.map((sourceSessionId) => ({ complete: true, sourceSessionId })),
  },
});

/** Each lane as "depth title tier", which is what the reader sees of the structure. */
const outline = (lanes: readonly CampaignLane[]): string[] =>
  lanes.map((lane) =>
    lane.kind === 'reviews'
      ? `${lane.depth} [${lane.nodes.length} reviews]`
      : `${lane.depth} ${lane.node.row.source?.sourceSessionId} ${lane.tier}`,
  );

const rowNamed = (id: string): SerializedRow => {
  const row = campaignMapFixtureRows.find((candidate) => candidate.source?.sourceSessionId === id);
  if (!row?.source) {
    throw new Error(`No fixture session ${id}`);
  }
  return row;
};

const review = (id: string, date: string): SerializedRow => {
  const { subagent: _subagent, ...row } = rowNamed('forecast-model');
  return {
    ...row,
    date,
    endDate: date,
    origin: 'classifier',
    source: {
      harnessKey: 'codex',
      machineId: MACHINE,
      machineLabel: 'Demo workstation',
      rootSourceSessionId: 'forecast-root',
      sourceSessionId: id,
    },
  };
};

describe('campaign lanes', () => {
  test('hangs each session on its recorded launch and says which ones have none', () => {
    const { lanes, tiers } = buildCampaignLanes(
      mapOf(mainRows),
      [answer(campaignMapFixtureLaunches, ['forecast-root', 'forecast-ingestion'])],
      new Set(),
    );
    expect(outline(lanes)).toEqual([
      '0 forecast-root root',
      '1 forecast-model launch-recorded',
      '1 forecast-ingestion launch-recorded',
      '2 forecast-tests launch-recorded',
      '1 forecast-review parent-declared',
    ]);
    expect(tiers).toMatchObject({ 'launch-recorded': 3, 'parent-declared': 1, root: 1, unresolved: 0 });
    const ingestion = lanes[2];
    expect(ingestion).toMatchObject({ followUps: 1, launchMs: Date.parse('2026-06-11T08:07:00.000Z') });
    // The launch and the start stay two facts: the gap between them is shown, never closed.
    expect(ingestion?.kind === 'session' && laneEvidence(ingestion, 'Build forecast model')).toBe(
      'Launch recorded 06-11 08:07:00 UTC, first recorded activity 3m later, by Build forecast model',
    );
  });

  test('never infers a launch time, and tells an unread launch from an uncaptured one', () => {
    const map = mapOf(mainRows);
    const unread = buildCampaignLanes(map, [], new Set());
    expect(unread.tiers).toMatchObject({ 'launch-recorded': 0, 'launch-unread': 4 });
    const uncaptured = buildCampaignLanes(map, [answer([], [])], new Set());
    expect(uncaptured.tiers).toMatchObject({ 'launch-not-captured': 4, 'launch-unread': 0 });
    for (const lane of [...unread.lanes, ...uncaptured.lanes]) {
      expect(lane.kind === 'session' && lane.launchMs).toBeNull();
    }
  });

  test('says when the missing launch may only be missing from a partial capture', () => {
    const complete = answer(campaignMapFixtureLaunches, ['forecast-root', 'forecast-ingestion']);
    const partial = {
      ...complete,
      result: { ...complete.result, parents: complete.result.parents.map((entry) => ({ ...entry, complete: false })) },
    };
    const { lanes, tiers } = buildCampaignLanes(mapOf(mainRows), [partial], new Set());
    expect(outline(lanes)).toContain('1 forecast-review launch-maybe-missed');
    expect(tiers).toMatchObject({ 'launch-maybe-missed': 1, 'launch-recorded': 3, 'parent-declared': 0 });
  });

  test('lets the declared parent settle a launch two sessions claim', () => {
    const claim = (parentSourceSessionId: string, occurredAt: string): SessionLaunch => ({
      childSourceSessionId: 'forecast-ingestion',
      evidence: 'codex-spawn-output',
      kind: 'spawn',
      occurredAt,
      parentSourceSessionId,
    });
    const { lanes } = buildCampaignLanes(
      mapOf(mainRows),
      [
        answer(
          [claim('forecast-model', '2026-06-11T08:06:00.000Z'), claim('forecast-root', '2026-06-11T08:07:00.000Z')],
          ['forecast-root'],
        ),
      ],
      new Set(),
    );
    expect(
      lanes.find((lane) => lane.kind === 'session' && lane.node.row.source?.sourceSessionId === 'forecast-ingestion'),
    ).toMatchObject({ depth: 1, launchMs: Date.parse('2026-06-11T08:07:00.000Z') });
  });

  test('puts a nested agent under the session that launched it when its row only names the enclosing one', () => {
    const tests = rowNamed('forecast-tests');
    const flattened = mainRows.map((row) =>
      row === tests ? { ...row, source: { ...tests.source!, parentSourceSessionId: 'forecast-root' } } : row,
    );
    const map = mapOf(flattened);
    expect(outline(buildCampaignLanes(map, [], new Set()).lanes)).toContain('1 forecast-tests launch-unread');
    const launched = buildCampaignLanes(map, [answer(campaignMapFixtureLaunches, ['forecast-ingestion'])], new Set());
    expect(outline(launched.lanes)).toContain('2 forecast-tests launch-recorded');
  });

  test('refuses a launch that would hang a session under its own descendant', () => {
    const loop: SessionLaunch = {
      childSourceSessionId: 'forecast-ingestion',
      evidence: 'codex-spawn-output',
      kind: 'spawn',
      occurredAt: '2026-06-11T08:01:00.000Z',
      parentSourceSessionId: 'forecast-tests',
    };
    const { lanes } = buildCampaignLanes(
      mapOf(mainRows),
      [answer([loop], ['forecast-tests', 'forecast-root'])],
      new Set(),
    );
    expect(outline(lanes)).toContain('1 forecast-ingestion parent-declared');
    expect(lanes).toHaveLength(mainRows.length);
  });

  test('folds the automated reviews into one counted lane and lists every one of them when unfolded', () => {
    const map = mapOf([
      ...mainRows,
      review('review-1', '2026-06-11T08:12:00.000Z'),
      review('review-2', '2026-06-11T08:14:00.000Z'),
      review('review-3', '2026-06-11T08:16:00.000Z'),
    ]);
    const folded = buildCampaignLanes(map, [], new Set());
    expect(outline(folded.lanes).slice(0, 3)).toEqual([
      '0 forecast-root root',
      '1 [3 reviews]',
      '1 forecast-model launch-unread',
    ]);
    expect(folded.tiers.review).toBe(3);
    const open = buildCampaignLanes(map, [], new Set([campaignReviewsKey(map)]));
    expect(outline(open.lanes).slice(1, 5)).toEqual([
      '1 [3 reviews]',
      '2 review-1 review',
      '2 review-2 review',
      '2 review-3 review',
    ]);
    expect(open.lanes).toHaveLength(map.nodes.length + 1);
  });

  test('keeps a harness without lineage visible and labelled', () => {
    const { lanes, tiers } = buildCampaignLanes(mapOf([rowNamed('cursor-layout')]), [], new Set());
    expect(outline(lanes)).toEqual(['0 cursor-layout lineage-unsupported']);
    expect(tiers['lineage-unsupported']).toBe(1);
  });

  test('collapses a session with everything under it', () => {
    const map = mapOf(mainRows);
    const ingestion = map.nodes.find((node) => node.row.source?.sourceSessionId === 'forecast-ingestion');
    const { lanes } = buildCampaignLanes(map, [], new Set([ingestion?.row.rowId ?? '']));
    expect(outline(lanes).some((lane) => lane.includes('forecast-tests'))).toBe(false);
    expect(lanes.find((lane) => lane.key === ingestion?.row.rowId)).toMatchObject({ hasChildren: true, open: false });
  });
});

describe('campaign launch reads', () => {
  test('asks once per machine and harness, leaves reviews out and stays under the bound', () => {
    const [root] = mainRows;
    const many = Array.from({ length: MAX_SESSION_LAUNCH_QUERY_PARENTS + 1 }, (_, index) =>
      enrichSessionPresentationRow({ ...root!, source: { ...root!.source!, sourceSessionId: `session-${index}` } }),
    );
    const requests = campaignLaunchRequests([
      ...many,
      enrichSessionPresentationRow(review('review-1', '2026-06-11T08:12:00.000Z')),
      enrichSessionPresentationRow(rowNamed('release-notes')),
    ]);
    expect(
      requests.map(({ harnessKey, parentSourceSessionIds }) => [harnessKey, parentSourceSessionIds.length]),
    ).toEqual([
      ['codex', MAX_SESSION_LAUNCH_QUERY_PARENTS],
      ['codex', 1],
      ['claude', 1],
    ]);
  });
});

describe('lane connectors', () => {
  test('draws a launch from its parent to its lane, only for the lanes in range', () => {
    const map = mapOf(mainRows);
    const { lanes } = buildCampaignLanes(
      map,
      [answer(campaignMapFixtureLaunches, ['forecast-root', 'forecast-ingestion'])],
      new Set(),
    );
    const indexes = new Map(lanes.map((lane, index) => [lane.key, index]));
    const timeWindow = campaignLanesWindow(map.nodes);
    const parts = (range: { start: number; end: number }) =>
      [...laneConnectors({ activeKey: null, indexes, lanes, range, timeWindow })].map(([index, connectors]) => [
        index,
        connectors.map(({ part }) => part),
      ]);
    expect(parts({ end: 5, start: 0 })).toEqual([
      [0, ['leave', 'leave']],
      [1, ['land', 'cross']],
      [2, ['land', 'leave']],
      [3, ['land']],
    ]);
    // The root is above the range: its line still comes in from the top.
    expect(parts({ end: 3, start: 2 })).toEqual([[2, ['land']]]);
  });
});

describe('lane ticks', () => {
  const ticksOf = (from: string, to: string, count: number) =>
    campaignLaneTicks({ fromMs: Date.parse(from), toMs: Date.parse(to) }, count).map((tick) => tick.label);

  test('stand on round UTC instants and name the day once a window passes midnight', () => {
    expect(ticksOf('2026-06-11T08:00:00.000Z', '2026-06-11T09:20:00.000Z', 5)).toEqual(['08:00', '08:30', '09:00']);
    expect(ticksOf('2026-06-11T08:00:00.000Z', '2026-06-11T08:00:20.000Z', 6)).toEqual([
      '08:00:00',
      '08:00:05',
      '08:00:10',
      '08:00:15',
      '08:00:20',
    ]);
    expect(ticksOf('2026-06-11T20:00:00.000Z', '2026-06-13T04:00:00.000Z', 5)).toEqual(['06-12', '12:00', '06-13']);
    expect(ticksOf('2026-01-01T00:00:00.000Z', '2036-01-01T00:00:00.000Z', 6).length).toBeLessThanOrEqual(7);
  });
});
