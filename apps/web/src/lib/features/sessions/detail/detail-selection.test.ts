import { describe, expect, test } from 'bun:test';
import type { SessionPageItem, SessionPresentationRow, SessionQueryRequest } from '@ai-usage/report-core/session-query';
import { buildCampaignChronology, sessionCampaignIdentityForRow } from '@ai-usage/report-core/session-query';
import { syntheticSessionRow } from '../table/session-table.fixtures';
import {
  type DetailSelectionWindow,
  missingDetailRouteMessage,
  neighborStepKey,
  rememberOpenedSession,
  resolveDetailSelection,
  routeForRow,
  routeForSelection,
  sessionLookupRowWithReresolve,
  sessionReresolveRequest,
  sessionSourceIdentity,
} from './detail-selection';

const query: SessionQueryRequest = {
  cursor: null,
  filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
  pageSize: 100,
  range: { from: null, to: null },
  revision: 'revision-a',
  sort: [{ desc: true, id: 'date' }],
};

const row = (rowId: string, overrides: Partial<SessionPresentationRow> = {}): SessionPresentationRow =>
  ({ rowId, sessionLabel: rowId, ...overrides }) as SessionPresentationRow;

const campaignItem = (campaignKey: string, rowId: string): SessionPageItem => ({
  campaignKey,
  chronology: buildCampaignChronology([row(rowId, { campaignKey })]),
  kind: 'campaign',
  row: row(rowId, { campaignKey, campaignTotalCount: 3, campaignVisibleCount: 3 }),
});

const window = (overrides: Partial<DetailSelectionWindow> = {}): DetailSelectionWindow => ({
  campaignChildren: new Map(),
  campaignSessions: new Map(),
  items: [campaignItem('campaign-a', 'root-a')],
  query,
  sessionCount: 42,
  timeZone: 'UTC',
  ...overrides,
});

describe('detail selection from the route', () => {
  test('keeps an explicitly selected root member separate from its campaign aggregate', () => {
    const root = row('root-a', { campaignKey: 'campaign-a' });
    expect(
      routeForSelection(
        { row: root, target: { kind: 'session', reportRowId: root.rowId, summaryRow: root } },
        window(),
      ),
    ).toEqual({ kind: 'session', rowId: 'root-a' });
    expect(routeForSelection({ row: root }, window())).toEqual({ campaignKey: 'campaign-a', kind: 'campaign' });
  });

  test('never relabels retained lookup rows with the new report revision', () => {
    const input = {
      campaignLookup: campaignItem('outside-window', 'old-root'),
      campaignLookupRevision: 'revision-old',
      contextRows: [],
      lookupRow: row('old-member'),
      lookupRevision: 'revision-old',
      revision: query.revision,
      window: window(),
    };
    for (const route of [
      { kind: 'session' as const, rowId: 'old-member' },
      { campaignKey: 'outside-window', kind: 'campaign' as const },
    ]) {
      const state = resolveDetailSelection({ ...input, route });
      expect(state.kind).toBe('open');
      if (state.kind !== 'open') {
        throw new Error('Expected the retained selection');
      }
      expect(state.selection.revision).toBe('revision-old');
      expect(state.selection.query).toBeUndefined();
    }
  });

  test('closes without a route and opens a campaign from the loaded window', () => {
    expect(
      resolveDetailSelection({
        campaignLookup: undefined,
        contextRows: [],
        lookupRow: undefined,
        revision: 'revision-a',
        route: null,
        window: window(),
      }),
    ).toEqual({ kind: 'closed' });
    const state = resolveDetailSelection({
      campaignLookup: undefined,
      contextRows: [],
      lookupRow: undefined,
      revision: 'revision-a',
      route: { campaignKey: 'campaign-a', kind: 'campaign' },
      window: window(),
    });
    expect(state.kind).toBe('open');
    if (state.kind !== 'open') {
      throw new Error('expected an open campaign');
    }
    expect(state.selection.query).toBe(query);
    expect(state.selection.total).toBe(42);
    expect(state.selection.target).toMatchObject({ campaignKey: 'campaign-a', kind: 'campaign-root', totalCount: 3 });
    expect(routeForSelection(state.selection)).toEqual({ campaignKey: 'campaign-a', kind: 'campaign' });
  });

  test('opens a campaign member with the campaign-scoped query and its member count', () => {
    const member = row('child-1', { campaignKey: 'campaign-a' });
    const state = resolveDetailSelection({
      campaignLookup: undefined,
      contextRows: [],
      lookupRow: undefined,
      revision: 'revision-a',
      route: { kind: 'session', rowId: 'child-1' },
      window: window({
        campaignSessions: new Map([['campaign-a', { items: [member], root: row('root-a'), sessionCount: 7 }]]),
      }),
    });
    if (state.kind !== 'open') {
      throw new Error('expected an open member');
    }
    expect(state.selection.row).toBe(member);
    expect(state.selection.total).toBe(7);
    expect(state.selection.query?.filters.fields.campaign).toBe('campaign-a');
    expect(state.selection.target).toEqual({ kind: 'session', reportRowId: 'child-1', summaryRow: member });
    expect(routeForSelection(state.selection)).toEqual({ kind: 'session', rowId: 'child-1' });
    // A neighbor row that is a campaign root in the loaded window opens the campaign.
    expect(routeForSelection({ row: row('root-a') }, window())).toEqual({
      campaignKey: 'campaign-a',
      kind: 'campaign',
    });
    expect(routeForSelection({ row: row('root-a') })).toEqual({ kind: 'session', rowId: 'root-a' });
    expect(routeForRow(campaignItem('campaign-a', 'root-a').row)).toEqual({
      campaignKey: 'campaign-a',
      kind: 'campaign',
    });
    expect(routeForRow(row('child-1', { campaignKey: 'campaign-a', campaignTotalCount: 1 }))).toEqual({
      kind: 'session',
      rowId: 'child-1',
    });
    expect(routeForRow(row('solo'))).toEqual({ kind: 'session', rowId: 'solo' });
  });

  test('never shows a campaign aggregate under a session URL', () => {
    const state = resolveDetailSelection({
      campaignLookup: undefined,
      contextRows: [],
      lookupRow: undefined,
      revision: 'revision-a',
      route: { kind: 'session', rowId: 'root-a' },
      window: window(),
    });
    expect(state).toEqual({ kind: 'loading', lookup: 'session' });
    const withRoot = resolveDetailSelection({
      campaignLookup: undefined,
      contextRows: [],
      lookupRow: undefined,
      revision: 'revision-a',
      route: { kind: 'session', rowId: 'root-a' },
      window: window({
        campaignSessions: new Map([['campaign-a', { items: [], root: row('root-a'), sessionCount: 3 }]]),
      }),
    });
    expect(withRoot).toMatchObject({ kind: 'open', selection: { row: { rowId: 'root-a' }, total: 3 } });
    const single = resolveDetailSelection({
      campaignLookup: undefined,
      contextRows: [],
      lookupRow: undefined,
      revision: 'revision-a',
      route: { kind: 'session', rowId: 'solo' },
      window: window({
        items: [
          {
            campaignKey: 'campaign-solo',
            chronology: buildCampaignChronology([row('solo')]),
            kind: 'campaign',
            row: row('solo', { campaignKey: 'campaign-solo', campaignTotalCount: 1, campaignVisibleCount: 1 }),
          },
        ],
      }),
    });
    expect(single).toMatchObject({ kind: 'open', selection: { row: { rowId: 'solo' }, total: 42 } });
    const aggregateInContext = resolveDetailSelection({
      campaignLookup: undefined,
      contextRows: [campaignItem('campaign-a', 'root-a').row],
      lookupRow: undefined,
      revision: 'revision-a',
      route: { kind: 'session', rowId: 'root-a' },
      window: undefined,
    });
    expect(aggregateInContext).toEqual({ kind: 'loading', lookup: 'session' });
  });

  test('falls back to context rows, then asks for a lookup, then reports a missing row', () => {
    const contextRow = row('top-3');
    const fromContext = resolveDetailSelection({
      campaignLookup: undefined,
      contextRows: [contextRow],
      lookupRow: undefined,
      revision: 'revision-a',
      route: { kind: 'session', rowId: 'top-3' },
      window: undefined,
    });
    expect(fromContext).toMatchObject({ kind: 'open', selection: { revision: 'revision-a', row: contextRow } });
    expect(fromContext.kind === 'open' && fromContext.selection.query).toBeUndefined();

    const loading = resolveDetailSelection({
      campaignLookup: undefined,
      contextRows: [],
      lookupRow: undefined,
      revision: 'revision-a',
      route: { kind: 'session', rowId: 'elsewhere' },
      window: window(),
    });
    expect(loading).toEqual({ kind: 'loading', lookup: 'session' });

    const missing = resolveDetailSelection({
      campaignLookup: undefined,
      contextRows: [],
      lookupRow: null,
      revision: 'revision-a',
      route: { kind: 'session', rowId: 'elsewhere' },
      window: window(),
    });
    expect(missing).toEqual({ kind: 'missing', route: { kind: 'session', rowId: 'elsewhere' } });

    const found = resolveDetailSelection({
      campaignLookup: undefined,
      contextRows: [],
      lookupRow: row('elsewhere'),
      revision: 'revision-a',
      route: { kind: 'session', rowId: 'elsewhere' },
      window: window(),
    });
    expect(found).toMatchObject({ kind: 'open', selection: { revision: 'revision-a', row: { rowId: 'elsewhere' } } });
  });

  test('a matching session outside the loaded page keeps its query for the next keyboard step', () => {
    const session = syntheticSessionRow(0);
    const campaign = sessionCampaignIdentityForRow(session).campaignKey;
    const scopedQuery: SessionQueryRequest = {
      ...query,
      // The fixture is active on Saturday at 12:30 UTC, 14:30 in Paris.
      filters: { ...query.filters, fields: { campaign }, localTimeCell: { hour: 14, weekday: 5 } },
    };
    const selected = (
      scope: SessionQueryRequest,
      timeZone = 'Europe/Paris',
      requestedNeighbor: string | null = neighborStepKey(scope, session.rowId),
    ) => {
      const state = resolveDetailSelection({
        campaignLookup: undefined,
        contextRows: [],
        lookupRow: session,
        revision: query.revision,
        route: { kind: 'session', rowId: session.rowId },
        window: window({ query: scope, requestedNeighbor, timeZone }),
      });
      if (state.kind !== 'open') {
        throw new Error('A direct link should still open the session outside the current filters.');
      }
      return state.selection;
    };
    expect(selected(scopedQuery)).toMatchObject({ query: scopedQuery, row: session, total: 42 });
    expect(selected(scopedQuery, 'Europe/Paris', null).query).toBeUndefined();
    expect(selected(scopedQuery, 'Europe/Paris', neighborStepKey(scopedQuery, 'different')).query).toBeUndefined();
    const stale = neighborStepKey({ ...scopedQuery, revision: 'older' }, session.rowId);
    expect(selected(scopedQuery, 'Europe/Paris', stale).query).toBeUndefined();
    const otherScope = neighborStepKey(query, session.rowId);
    expect(selected(scopedQuery, 'Europe/Paris', otherScope).query).toBeUndefined();
    expect(selected(scopedQuery, 'UTC').query).toBeUndefined();
    expect(selected({ ...query, filters: { ...query.filters, fields: { campaign: 'other' } } }).query).toBeUndefined();
    expect(selected({ ...query, range: { from: '2026-08-02T00:00:00.000Z', to: null } }).query).toBeUndefined();
  });

  test('resolves a campaign the window does not hold through the campaign lookup', () => {
    const loading = resolveDetailSelection({
      campaignLookup: undefined,
      contextRows: [],
      lookupRow: undefined,
      revision: 'revision-a',
      route: { campaignKey: 'campaign-z', kind: 'campaign' },
      window: window(),
    });
    expect(loading).toEqual({ kind: 'loading', lookup: 'campaign' });
    const found = resolveDetailSelection({
      campaignLookup: campaignItem('campaign-z', 'root-z'),
      contextRows: [],
      lookupRow: undefined,
      revision: 'revision-a',
      route: { campaignKey: 'campaign-z', kind: 'campaign' },
      window: window(),
    });
    expect(found).toMatchObject({ kind: 'open', selection: { query, row: { rowId: 'root-z' }, total: 42 } });
    const missing = resolveDetailSelection({
      campaignLookup: null,
      contextRows: [],
      lookupRow: undefined,
      revision: 'revision-a',
      route: { campaignKey: 'campaign-z', kind: 'campaign' },
      window: window(),
    });
    expect(missing).toEqual({ kind: 'missing', route: { campaignKey: 'campaign-z', kind: 'campaign' } });
  });
});

describe('an open session detail across a newer revision', () => {
  const source = { harness: 'Codex', machineId: 'machine-a', sourceSessionId: 'session-a' };
  const sourced = (rowId: string, sourceSessionId = 'session-a'): SessionPresentationRow =>
    row(rowId, {
      harness: 'Codex',
      source: { harnessKey: 'codex', machineId: 'machine-a', sourceSessionId },
    });
  const route = { kind: 'session' as const, rowId: 'row-old' };
  const openAt = (revision: string, shown = sourced('row-old')) =>
    resolveDetailSelection({
      campaignLookup: undefined,
      contextRows: [shown],
      lookupRow: undefined,
      revision,
      route,
      window: undefined,
    });

  test('names the source identity of a row only when the row carries a whole one', () => {
    expect(sessionSourceIdentity(sourced('row-old'))).toEqual(source);
    expect(sessionSourceIdentity(row('no-source', { harness: 'Codex' }))).toBeNull();
    expect(
      sessionSourceIdentity(
        row('no-machine', { harness: 'Codex', source: { harnessKey: 'codex', sourceSessionId: 's' } }),
      ),
    ).toBeNull();
    expect(
      sessionSourceIdentity(
        row('no-session', { harness: 'Codex', source: { harnessKey: 'codex', machineId: 'm', sourceSessionId: null } }),
      ),
    ).toBeNull();
  });

  test('remembers the session the route showed, and keeps it while the route no longer resolves', () => {
    const opened = rememberOpenedSession(null, { revision: 'revision-a', route, state: openAt('revision-a') });
    expect(opened).toEqual({ revision: 'revision-a', rowId: 'row-old', source });
    const missing = { kind: 'missing' as const, route };
    expect(rememberOpenedSession(opened, { revision: 'revision-b', route, state: missing })).toBe(opened);
    expect(rememberOpenedSession(opened, { revision: 'revision-b', route: null, state: { kind: 'closed' } })).toBe(
      opened,
    );
    // A row shown under another route (a re-resolved row before its URL follows) is not this route's session.
    expect(
      rememberOpenedSession(null, { revision: 'revision-b', route, state: openAt('revision-b', sourced('row-new')) }),
    ).toBeNull();
    // A row without a source identity cannot be found again.
    expect(
      rememberOpenedSession(opened, {
        revision: 'revision-b',
        route: { kind: 'session', rowId: 'row-plain' },
        state: resolveDetailSelection({
          campaignLookup: undefined,
          contextRows: [row('row-plain')],
          lookupRow: undefined,
          revision: 'revision-b',
          route: { kind: 'session', rowId: 'row-plain' },
          window: undefined,
        }),
      }),
    ).toBe(opened);
  });

  test('asks the source identity only when the row identity is missing at a revision the session was not shown at', () => {
    const opened = { revision: 'revision-a', rowId: 'row-old', source };
    expect(sessionReresolveRequest({ exactRow: null, opened, revision: 'revision-b', route })).toEqual({
      revision: 'revision-b',
      rowId: 'row-old',
      source,
    });
    // Without a known identity (a reload, a bookmark) the route stays missing.
    expect(sessionReresolveRequest({ exactRow: null, opened: null, revision: 'revision-b', route })).toBeUndefined();
    expect(
      sessionReresolveRequest({
        exactRow: null,
        opened: { ...opened, rowId: 'row-other' },
        revision: 'revision-b',
        route,
      }),
    ).toBeUndefined();
    // The exact lookup still loading, or answering, decides first.
    expect(sessionReresolveRequest({ exactRow: undefined, opened, revision: 'revision-b', route })).toBeUndefined();
    expect(
      sessionReresolveRequest({ exactRow: sourced('row-old'), opened, revision: 'revision-b', route }),
    ).toBeUndefined();
    // At the revision the session was shown at, a missing row is not a moved identity.
    expect(sessionReresolveRequest({ exactRow: null, opened, revision: 'revision-a', route })).toBeUndefined();
    expect(
      sessionReresolveRequest({
        exactRow: null,
        opened,
        revision: 'revision-b',
        route: { campaignKey: 'campaign-a', kind: 'campaign' },
      }),
    ).toBeUndefined();
  });

  test('feeds the re-resolved row to the selection, loading while it is asked and missing when it misses', () => {
    const exactOnly = { asked: false, row: undefined };
    expect(sessionLookupRowWithReresolve(sourced('row-old'), exactOnly)).toEqual(sourced('row-old'));
    expect(sessionLookupRowWithReresolve(undefined, exactOnly)).toBeUndefined();
    expect(sessionLookupRowWithReresolve(null, exactOnly)).toBeNull();
    expect(sessionLookupRowWithReresolve(null, { asked: true, row: undefined })).toBeUndefined();
    expect(sessionLookupRowWithReresolve(null, { asked: true, row: null })).toBeNull();
    expect(sessionLookupRowWithReresolve(null, { asked: true, row: sourced('row-new') })).toEqual(sourced('row-new'));
  });

  test('says why a session route is missing when its identity is unknown', () => {
    expect(missingDetailRouteMessage(route, false)).toBe(
      'This session is not part of the current report revision. A running or renamed session gets a new link at each update; open it again from the list.',
    );
    expect(missingDetailRouteMessage(route, true)).toBe('This session is not part of the current report revision.');
    expect(missingDetailRouteMessage({ campaignKey: 'campaign-a', kind: 'campaign' }, false)).toBe(
      'This campaign is not part of the current report revision.',
    );
  });
});

describe('the steps the live destination takes when a newer revision moves the session of a detail link', () => {
  test('re-resolves the session, keeps it open, and follows it to its new identity', () => {
    const source = { harness: 'Codex', machineId: 'machine-a', sourceSessionId: 'session-a' };
    const shown = (rowId: string) => row(rowId, { harness: 'Codex', source: { harnessKey: 'codex', ...source } });
    const resolve = (input: {
      readonly contextRows: readonly SessionPresentationRow[];
      readonly lookupRow: SessionPresentationRow | null | undefined;
      readonly revision: string;
      readonly routeRowId: string;
    }) =>
      resolveDetailSelection({
        campaignLookup: undefined,
        contextRows: input.contextRows,
        lookupRow: input.lookupRow,
        lookupRevision: input.revision,
        revision: input.revision,
        route: { kind: 'session', rowId: input.routeRowId },
        window: undefined,
      });
    const oldRoute = { kind: 'session' as const, rowId: 'row-old' };

    // Revision A: the detail shows its session from the rows the reader opened it from.
    const atA = resolve({
      contextRows: [shown('row-old')],
      lookupRow: undefined,
      revision: 'revision-a',
      routeRowId: 'row-old',
    });
    const opened = rememberOpenedSession(null, { revision: 'revision-a', route: oldRoute, state: atA });

    // The detail holds its revision while open; revision B is served once it is closed, and the reader comes
    // back to the old link through history. The exact lookup of the old identity answers missing.
    const missingAtB = resolve({ contextRows: [], lookupRow: null, revision: 'revision-b', routeRowId: 'row-old' });
    expect(missingAtB.kind).toBe('missing');
    const stillOpened = rememberOpenedSession(opened, { revision: 'revision-b', route: oldRoute, state: missingAtB });
    const request = sessionReresolveRequest({
      exactRow: null,
      opened: stillOpened,
      revision: 'revision-b',
      route: oldRoute,
    });
    expect(request).toEqual({ revision: 'revision-b', rowId: 'row-old', source });

    // While the source identity is asked the detail loads instead of saying missing.
    const asking = resolve({
      contextRows: [],
      lookupRow: sessionLookupRowWithReresolve(null, { asked: true, row: undefined }),
      revision: 'revision-b',
      routeRowId: 'row-old',
    });
    expect(asking).toEqual({ kind: 'loading', lookup: 'session' });

    // The answer opens the session under its new identity before the route follows it.
    const answered = resolve({
      contextRows: [],
      lookupRow: sessionLookupRowWithReresolve(null, { asked: true, row: shown('row-new') }),
      revision: 'revision-b',
      routeRowId: 'row-old',
    });
    expect(answered.kind === 'open' && answered.selection.row.rowId).toBe('row-new');
    expect(answered.kind === 'open' && routeForSelection(answered.selection)).toEqual({
      kind: 'session',
      rowId: 'row-new',
    });

    // After the route is replaced, the re-resolved row is acquired and the new identity is remembered.
    const newRoute = { kind: 'session' as const, rowId: 'row-new' };
    const followed = resolve({
      contextRows: [shown('row-new')],
      lookupRow: undefined,
      revision: 'revision-b',
      routeRowId: 'row-new',
    });
    expect(followed.kind === 'open' && followed.selection.row.rowId).toBe('row-new');
    expect(rememberOpenedSession(stillOpened, { revision: 'revision-b', route: newRoute, state: followed })).toEqual({
      revision: 'revision-b',
      rowId: 'row-new',
      source,
    });
    expect(
      sessionReresolveRequest({ exactRow: undefined, opened: stillOpened, revision: 'revision-b', route: newRoute }),
    ).toBeUndefined();
  });
});
