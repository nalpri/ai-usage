import { describe, expect, test } from 'bun:test';
import {
  type FocusedReportQueryScope,
  focusedAdvancedAnalysisFingerprint,
  focusedBreakdownFingerprint,
  focusedOverviewFingerprint,
  focusedRevisionFingerprint,
} from './focused-report-query';
import type { SerializedRow } from './report-data';
import { sessionDetailRequestFingerprint } from './session-detail-request';
import {
  type SessionQueryFilters,
  type SessionQueryRequest,
  sessionCampaignChildrenFingerprint,
  sessionLookupFingerprint,
  sessionNeighborFingerprint,
  sessionQueryFingerprint,
  sessionRowIdentity,
} from './session-query';

// The FNV-1a 64 fingerprints of the Sessions and focused report queries, recorded once from the
// implementation at plan 142 and pasted as literals; nothing here calls the implementation to compute
// an expectation. `sessionRowIdentity` is the `rowId` of every Sessions row: deep links, session detail
// requests and the SQLite projection key rows by it, so moving it re-identifies every session. The
// query fingerprints and the page cursors built on them all come from the one FNV implementation,
// `fnv1a64.ts` (plan 144 packet C merged the copies in `focused-report-query.ts`,
// `session-detail-request.ts` and usage-store's `session-query-sqlite.ts`, which now issues cursors
// with this package's codec); a reimplementation must stay bit-identical on these values. Do not
// update a value to make a test pass: an intentional identity change states which session ids move
// (`docs/local-store-upgrade.md`, ADR 0089 collector-declared row retirement; plan 129 owns row keys).
// Several inputs carry U+1F600, outside the Basic Multilingual Plane: the hashes iterate code points,
// and a reimplementation over UTF-16 code units would hash its two surrogates instead.

const GOLDEN_FILTERS: SessionQueryFilters = {
  fields: { model: 'gpt-5', project: 'golden-project' },
  harness: ['Codex', 'Claude Code'],
  localTimeCell: { hour: 14, weekday: 2 },
  machine: ['golden-machine'],
  origin: ['human'],
  query: '  Golden \u{1F600} ',
};

const GOLDEN_RANGE = { from: '2026-05-01T00:00:00.000Z', to: '2026-05-31T23:59:59.999Z' };

const GOLDEN_QUERY: SessionQueryRequest = {
  cursor: null,
  filters: GOLDEN_FILTERS,
  pageSize: 25,
  range: GOLDEN_RANGE,
  revision: 'golden-revision-1',
  sort: [
    { desc: true, id: 'date' },
    { desc: false, id: 'cost' },
  ],
};

const GOLDEN_SCOPE: FocusedReportQueryScope = {
  filters: GOLDEN_FILTERS,
  range: GOLDEN_RANGE,
  revision: 'golden-revision-1',
};

// The same request with every object's keys in another order (plan 148 packet C2): a fingerprint hashes
// the parsed request, never the order in which its keys arrived, so these keep the literals above.
const SHUFFLED_FILTERS = {
  query: GOLDEN_FILTERS.query,
  origin: ['human'],
  machine: ['golden-machine'],
  localTimeCell: { weekday: 2, hour: 14 },
  harness: ['Codex', 'Claude Code'],
  fields: { project: 'golden-project', model: 'gpt-5' },
} as SessionQueryFilters;

const SHUFFLED_RANGE = { to: GOLDEN_RANGE.to, from: GOLDEN_RANGE.from };

const SHUFFLED_QUERY = {
  sort: [
    { id: 'date', desc: true },
    { id: 'cost', desc: false },
  ],
  revision: 'golden-revision-1',
  range: SHUFFLED_RANGE,
  pageSize: 25,
  filters: SHUFFLED_FILTERS,
  cursor: null,
} as SessionQueryRequest;

const SHUFFLED_SCOPE = {
  revision: 'golden-revision-1',
  range: SHUFFLED_RANGE,
  filters: SHUFFLED_FILTERS,
} as FocusedReportQueryScope;

const GOLDEN_ROW_ID = 'golden-row-\u{1F600}';

const GOLDEN_SESSION_ROW: SerializedRow = {
  activeDate: '2026-05-04T08:30:00.000Z',
  calls: 3,
  costActual: null,
  costApprox: 0.125,
  costKnown: true,
  date: '2026-05-04T08:00:00.000Z',
  durationMs: 1_800_000,
  endDate: '2026-05-04T08:30:00.000Z',
  freshTokens: 1250,
  harness: 'Codex',
  lineDelta: 16,
  linesAdded: 12,
  linesDeleted: 4,
  model: 'gpt-5',
  models: ['gpt-5', 'gpt-5-mini'],
  name: 'Golden \u{1F600} session',
  project: 'golden-project',
  projectSourceId: 'golden-machine|/fixture/golden',
  provider: 'OpenAI',
  sessionLabel: 'Golden \u{1F600} session',
  source: {
    harnessKey: 'codex',
    machineId: 'golden-machine',
    machineLabel: 'Golden machine',
    sourcePath: '/fixture/golden/rollout.jsonl',
    sourceSessionId: 'golden-session-1',
  },
  tokCr: 400,
  tokCw: 0,
  tokIn: 1000,
  tokenTotal: 1650,
  tokOut: 250,
  tools: 2,
  turns: 4,
};

describe('session fingerprint goldens', () => {
  test('a Sessions row keeps its literal row identity', () => {
    expect(sessionRowIdentity(GOLDEN_SESSION_ROW)).toBe('session-row-v1:d18dd31dc77dd839');
  });

  test('the page, campaign children, neighbor and lookup requests keep their literal fingerprints', () => {
    expect(sessionQueryFingerprint(GOLDEN_QUERY)).toBe('session-query-v1:4e99881f62eac20e');
    expect(sessionCampaignChildrenFingerprint({ campaignKey: 'campaign:golden', query: GOLDEN_QUERY })).toBe(
      'session-campaign-children-v2:1fd16393f25a35bb',
    );
    expect(sessionNeighborFingerprint({ query: GOLDEN_QUERY, rowId: GOLDEN_ROW_ID })).toBe(
      'session-neighbor-v1:afc2a7c1d8324fbd',
    );
    expect(sessionLookupFingerprint({ revision: 'golden-revision-1', rowId: GOLDEN_ROW_ID })).toBe(
      'session-lookup-v1:c651374faa781efc',
    );
  });

  test('requests whose keys arrive in another order keep the same literal fingerprints', () => {
    expect(sessionQueryFingerprint(SHUFFLED_QUERY)).toBe('session-query-v1:4e99881f62eac20e');
    expect(sessionCampaignChildrenFingerprint({ query: SHUFFLED_QUERY, campaignKey: 'campaign:golden' })).toBe(
      'session-campaign-children-v2:1fd16393f25a35bb',
    );
    expect(sessionNeighborFingerprint({ rowId: GOLDEN_ROW_ID, query: SHUFFLED_QUERY })).toBe(
      'session-neighbor-v1:afc2a7c1d8324fbd',
    );
    expect(sessionLookupFingerprint({ rowId: GOLDEN_ROW_ID, revision: 'golden-revision-1' })).toBe(
      'session-lookup-v1:c651374faa781efc',
    );
    expect(sessionDetailRequestFingerprint({ rowId: GOLDEN_ROW_ID, revision: 'golden-revision-1' })).toBe(
      'session-detail-v2:c651374faa781efc',
    );
  });

  test('a session detail request keeps its literal fingerprint', () => {
    expect(sessionDetailRequestFingerprint({ revision: 'golden-revision-1', rowId: GOLDEN_ROW_ID })).toBe(
      'session-detail-v2:c651374faa781efc',
    );
  });
});

describe('focused report fingerprint goldens', () => {
  test('the overview, advanced analysis, breakdown and support requests keep their literal fingerprints', () => {
    expect(
      focusedOverviewFingerprint({
        includeAdvanced: true,
        query: GOLDEN_SCOPE,
        timeline: { dimension: 'model', granularity: 'week' },
      }),
    ).toBe('focused-overview-v1:4896d2d90a03bce9');
    expect(focusedAdvancedAnalysisFingerprint(GOLDEN_SCOPE)).toBe('focused-advanced-analysis-v1:2e0e1637be68cc27');
    expect(focusedBreakdownFingerprint({ query: GOLDEN_SCOPE })).toBe('focused-breakdown-v1:563ba3fe020e785f');
    expect(focusedBreakdownFingerprint({ includeObservatory: true, query: GOLDEN_SCOPE })).toBe(
      'focused-breakdown-v1:9b277030501b94fd',
    );
    expect(focusedRevisionFingerprint('support', { revision: 'golden-revision-1' })).toBe(
      'focused-support-v1:f12582f74cb7a8e5',
    );
  });

  test('requests whose keys arrive in another order keep the same literal fingerprints', () => {
    expect(
      focusedOverviewFingerprint({
        timeline: { granularity: 'week', dimension: 'model' },
        query: SHUFFLED_SCOPE,
        includeAdvanced: true,
      }),
    ).toBe('focused-overview-v1:4896d2d90a03bce9');
    expect(focusedAdvancedAnalysisFingerprint(SHUFFLED_SCOPE)).toBe('focused-advanced-analysis-v1:2e0e1637be68cc27');
    expect(focusedBreakdownFingerprint({ query: SHUFFLED_SCOPE })).toBe('focused-breakdown-v1:563ba3fe020e785f');
    expect(focusedBreakdownFingerprint({ query: SHUFFLED_SCOPE, includeObservatory: true })).toBe(
      'focused-breakdown-v1:9b277030501b94fd',
    );
  });
});
