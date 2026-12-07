import { describe, expect, test } from 'bun:test';
import { USAGE_UNAVAILABLE_HINT } from '../../../foundation/presentation/report-value';
import {
  columnVisibilityForSessionPreset,
  sessionColumnPresets,
  sessionColumnSchema,
} from '../../../foundation/session/session-table-schema';
import {
  applySessionFieldFilter,
  projectSessionCell,
  sessionSortDescendingByDefault,
  sessionSortForColumnChange,
  sessionTitleIsGeneric,
  shouldSelectSessionRowForKey,
  summarizeSessionRowProvenance,
} from './session-cell-projection';
import { sessionTableColumns, visibleSessionTableColumns } from './session-columns';
import { syntheticCampaignRow, syntheticSessionRow, syntheticSessionRows } from './session-table.fixtures';
import {
  createSessionTableModel,
  isTextSelectionGesture,
  snapshotSelection,
  toggleSessionRowExpanded,
} from './session-table-model';
import {
  isSessionPagePrefetchRequired,
  projectSessionVirtualRows,
  sessionVirtualBudgets,
} from './session-virtualization';

const CAMPAIGN_DURATION_PREFIX_PATTERN = /^Campaign time uses the root session only\./;

describe('Svelte session table schema adapter', () => {
  test('source-text search matches can have no highlight in the cleaned title', () => {
    const row = { ...syntheticSessionRow(0), sessionLabel: '**Update** &amp; test' };
    const cell = projectSessionCell(row, 'session', '&amp;');
    if (cell.kind !== 'session') {
      throw new Error('Expected title');
    }
    expect(cell.segments).toEqual([{ match: false, text: 'Update & test' }]);
    expect(row.sessionLabel).toBe('**Update** &amp; test');
  });
  test('normalizes only the presented session title, retaining raw data and search highlighting', () => {
    const row = { ...syntheticSessionRow(0), sessionLabel: '# **Update** &amp; `test`' };
    const cell = projectSessionCell(row, 'session', 'Update');
    expect(cell.kind).toBe('session');
    if (cell.kind !== 'session') {
      throw new Error('Expected session title projection');
    }
    expect(cell.segments.map((segment) => segment.text).join('')).toBe('Update & test');
    expect(cell.segments.some((segment) => segment.match && segment.text === 'Update')).toBe(true);
    expect(row.sessionLabel).toBe('# **Update** &amp; `test`');
  });
  test('preserves the exact 25-column contract and Work/Tokens/Reliability presets', () => {
    expect(sessionTableColumns).toHaveLength(25);
    expect(new Set(sessionTableColumns.map((column) => column.id)).size).toBe(25);
    expect(sessionTableColumns[1]?.id).toBe('session');
    expect(sessionColumnSchema.find((column) => column.id === 'session')?.hideable).toBe(false);
    expect(sessionColumnPresets.map(({ id }) => id)).toEqual(['work', 'tokens', 'reliability']);
    expect(visibleSessionTableColumns(columnVisibilityForSessionPreset('work')).map(({ id }) => id)).toEqual([
      'date',
      'session',
      'harness',
      'project',
      'model',
      'cost',
      'duration',
    ]);
    expect(visibleSessionTableColumns(columnVisibilityForSessionPreset('tokens')).map(({ id }) => id)).toEqual([
      'date',
      'session',
      'tokIn',
      'tokOut',
      'cache',
      'fresh',
      'rtkSaved',
    ]);
    expect(visibleSessionTableColumns(columnVisibilityForSessionPreset('reliability')).map(({ id }) => id)).toEqual([
      'date',
      'session',
      'harness',
      'machine',
      'provider',
      'subagent',
      'partial',
      'ambiguous',
    ]);
  });

  test('projects stable campaign and child identities through Table Core expansion', () => {
    const child = syntheticSessionRow(2);
    const campaign = syntheticCampaignRow(1, [child]);
    const collapsed = createSessionTableModel({
      expanded: {},
      rows: [campaign],
    });
    expect(collapsed.rows.map(({ id }) => id)).toEqual([campaign.rowId]);

    const expanded = createSessionTableModel({
      expanded: toggleSessionRowExpanded({}, campaign.rowId),
      rows: [campaign],
    });
    expect(expanded.rows.map(({ id }) => id)).toEqual([campaign.rowId, child.rowId]);
    expect(expanded.rows[1]?.depth).toBe(1);
  });

  test('projects interactive filters, highlighted titles, provenance, and campaign semantics for Svelte cells', () => {
    const row = {
      ...syntheticSessionRow(7),
      campaignClassifierCount: 2,
      campaignClassifierFreshTokens: 4321,
      campaignKey: 'campaign-seven',
      campaignTotalCount: 4,
      campaignVisibleCount: 3,
      costApprox: 1.25,
      costKnown: false,
      origin: 'classifier' as const,
      partial: true,
      titleSource: 'first-prompt' as const,
    };

    expect(projectSessionCell(row, 'harness', 'session')).toMatchObject({
      kind: 'harness-filter',
      label: row.harness,
      title: `Filter by ${row.harness}`,
    });
    expect(projectSessionCell(row, 'provider', 'session')).toMatchObject({
      field: 'provider',
      kind: 'field-filter',
      label: row.providerDisplay,
      value: row.providerDisplay,
    });
    expect(projectSessionCell(row, 'project', 'session')).toMatchObject({
      field: 'project',
      kind: 'field-filter',
      value: row.projectKey,
    });
    expect(projectSessionCell(row, 'model', 'session')).toMatchObject({
      field: 'model',
      kind: 'field-filter',
      value: row.modelKey,
    });
    expect(projectSessionCell(row, 'session', 'session')).toMatchObject({
      campaignLabel: 'Campaign · 3 of 4 sessions',
      classifierLabel: '+ 2 automated reviews · 4.32k fresh',
      kind: 'session',
      originLabel: 'Automated review',
    });
    expect(projectSessionCell(row, 'session', 'session')).toHaveProperty('segments.1.match', true);
    expect(projectSessionCell(row, 'session', 'session')).toHaveProperty('provenanceFacts');
    expect(projectSessionCell(row, 'cost', '')).toMatchObject({
      kind: 'value',
      label: '≥ $1.25',
      title: 'Known API-value subtotal; one or more model prices are unavailable',
    });
    expect(projectSessionCell(row, 'cost', '')).not.toHaveProperty(
      'provenanceFacts',
      expect.arrayContaining([expect.objectContaining({ kind: 'partial-api-price' })]),
    );
    expect(projectSessionCell({ ...row, costApprox: 0 }, 'cost', '')).not.toHaveProperty(
      'provenanceFacts',
      expect.arrayContaining([expect.objectContaining({ kind: 'unknown-api-price' })]),
    );
  });

  test('marks a declared non-interactive launch at every depth, and nothing for interactive or absent launches', () => {
    const withLaunch = (
      row: ReturnType<typeof syntheticSessionRow>,
      launchMode: 'exec' | 'interactive' | undefined,
    ): ReturnType<typeof syntheticSessionRow> => ({
      ...row,
      source: {
        harnessKey: 'codex',
        sourceSessionId: row.rowId,
        ...(launchMode === undefined ? {} : { launchMode }),
      },
    });
    const launchLabel = (row: ReturnType<typeof syntheticSessionRow>) =>
      (projectSessionCell(row, 'session', '') as { launchLabel?: unknown }).launchLabel;
    const child = withLaunch(syntheticSessionRow(2), 'exec');
    const root = withLaunch(syntheticCampaignRow(1, [child]), 'exec');
    const expanded = createSessionTableModel({ expanded: toggleSessionRowExpanded({}, root.rowId), rows: [root] });
    expect(expanded.rows.map((row) => [row.depth, launchLabel(row.original)])).toEqual([
      [0, 'Non-interactive'],
      [1, 'Non-interactive'],
    ]);

    expect(launchLabel(withLaunch(root, 'interactive'))).toBeNull();
    expect(launchLabel(withLaunch(root, undefined))).toBeNull();
    const { source: _source, ...withoutSource } = root;
    expect(launchLabel(withoutSource)).toBeNull();
    // The origin qualifier keeps its own rule: only an automated review carries it.
    expect(projectSessionCell(withLaunch(root, 'exec'), 'session', '')).toMatchObject({ originLabel: null });
    expect(
      projectSessionCell({ ...withLaunch(root, 'exec'), origin: 'classifier' as const }, 'session', ''),
    ).toMatchObject({ launchLabel: 'Non-interactive', originLabel: 'Automated review' });
  });

  test('presents unknown campaign actual and subscription value as unknown and partial ones as lower bounds', () => {
    const campaign = { ...syntheticCampaignRow(3), costActual: null };
    expect(projectSessionCell(campaign, 'actual', '')).toMatchObject({ kind: 'value', label: '—' });
    expect(projectSessionCell(campaign, 'quota', '')).toMatchObject({ kind: 'value', label: '—' });

    const partial = {
      ...syntheticCampaignRow(3),
      campaignActualUnknownCount: 2,
      campaignQuotaUnknownCount: 1,
      costActual: 4,
      costQuota: 0,
    };
    expect(projectSessionCell(partial, 'actual', '')).toMatchObject({ kind: 'value', label: '≥ $4.00' });
    expect(projectSessionCell(partial, 'actual', '')).toHaveProperty(
      'provenanceFacts',
      expect.arrayContaining([expect.objectContaining({ kind: 'partial-actual-cost' })]),
    );
    expect(projectSessionCell(partial, 'quota', '')).toMatchObject({ kind: 'value', label: '≥ $0.00' });
    const { campaignQuotaUnknownCount: _unknown, ...measuredZero } = partial;
    expect(projectSessionCell(measuredZero, 'quota', '')).toMatchObject({ label: '$0.00' });
  });

  test('treats only harness-declared fallback titles as generic', () => {
    const row = syntheticSessionRow(3);

    expect(sessionTitleIsGeneric({ ...row, titleSource: 'ai' })).toBe(false);
    expect(sessionTitleIsGeneric({ ...row, titleSource: 'first-prompt' })).toBe(false);
    expect(sessionTitleIsGeneric({ ...row, titleSource: 'agent-role' })).toBe(true);
    expect(sessionTitleIsGeneric({ ...row, titleSource: 'id' })).toBe(true);
    expect(sessionTitleIsGeneric(row)).toBe(false);
  });

  test('inherits the campaign root title for generic children without touching the child label', () => {
    const generic = { ...syntheticSessionRow(3), titleSource: 'agent-role' as const };
    const inherited = projectSessionCell(generic, 'session', '', 'Root campaign title');

    expect(inherited).toMatchObject({ inheritedTitle: 'Root campaign title', kind: 'session' });
    expect(inherited).toHaveProperty('segments.0.text', generic.sessionLabel);
    // No root label means a top-level row: the caller only passes one for children.
    expect(projectSessionCell(generic, 'session', '')).toHaveProperty('inheritedTitle', null);
    expect(projectSessionCell({ ...generic, titleSource: 'ai' }, 'session', '', 'Root campaign title')).toHaveProperty(
      'inheritedTitle',
      null,
    );
    expect(projectSessionCell(generic, 'session', '', generic.sessionLabel)).toHaveProperty('inheritedTitle', null);
    expect(projectSessionCell(generic, 'session', '', '')).toHaveProperty('inheritedTitle', null);
  });

  test('keeps the duration value calm while the tooltip explains campaign-root time', () => {
    const campaignDuration = projectSessionCell(syntheticCampaignRow(5), 'duration', '');
    const sessionDuration = projectSessionCell(syntheticSessionRow(5), 'duration', '');

    expect(campaignDuration).toMatchObject({ kind: 'value', label: '6m' });
    expect(campaignDuration).toHaveProperty('title', expect.stringMatching(CAMPAIGN_DURATION_PREFIX_PATTERN));
    expect(sessionDuration).toMatchObject({ kind: 'value', label: '6m' });
    expect(sessionDuration).not.toHaveProperty('title', expect.stringMatching(CAMPAIGN_DURATION_PREFIX_PATTERN));
  });

  test('offers campaign expansion only when another member can exist', () => {
    const singleton = syntheticCampaignRow(3);
    const loadable = { ...singleton, campaignTotalCount: 2 };
    const modelFor = (row: typeof singleton) =>
      createSessionTableModel({
        canLoadCampaignChildren: true,
        expanded: {},
        rows: [row],
      });

    expect(modelFor(singleton).rows[0]?.getCanExpand()).toBe(false);
    expect(modelFor(loadable).rows[0]?.getCanExpand()).toBe(true);
  });

  test('summarizes only facts shared by multiple visible metric columns', () => {
    const tokenColumnIds = visibleSessionTableColumns(columnVisibilityForSessionPreset('tokens')).map(({ id }) => id);
    const workColumnIds = visibleSessionTableColumns(columnVisibilityForSessionPreset('work')).map(({ id }) => id);
    const partialTokens = summarizeSessionRowProvenance({ ...syntheticSessionRow(1), partial: true }, tokenColumnIds);

    expect(partialTokens.shared).toHaveLength(1);
    expect(partialTokens.shared[0]).toMatchObject({
      columns: ['Input tokens', 'Output tokens', 'Cache read', 'Fresh tokens'],
      fact: { kind: 'partial-session' },
    });
    expect(partialTokens.sharedKinds).toEqual(new Set(['partial-session']));
    expect(summarizeSessionRowProvenance({ ...syntheticSessionRow(1), partial: true }, workColumnIds).shared).toEqual(
      [],
    );
    expect(
      summarizeSessionRowProvenance({ ...syntheticSessionRow(1), usageUnavailable: true }, tokenColumnIds).shared,
    ).toEqual([
      expect.objectContaining({
        columns: ['Input tokens', 'Output tokens', 'Cache read', 'Fresh tokens'],
        fact: expect.objectContaining({ kind: 'usage-unavailable' }),
      }),
    ]);
    expect(partialTokens.shared.some(({ fact }) => fact.kind === 'title-derived')).toBe(false);
  });

  test('pairs compact token labels with exact-count tooltips', () => {
    expect(projectSessionCell({ ...syntheticSessionRow(1), tokIn: 36_971 }, 'tokIn', '')).toMatchObject({
      kind: 'value',
      label: '37k',
      title: '36,971',
    });
    expect(
      projectSessionCell({ ...syntheticSessionRow(1), tokIn: 36_971, usageUnavailable: true }, 'tokIn', ''),
    ).toMatchObject({
      kind: 'value',
      label: '—',
      title: USAGE_UNAVAILABLE_HINT,
    });
  });

  test('preserves exact headers, unavailable hints, RTK details, and compact line deltas', () => {
    expect(sessionTableColumns.find(({ id }) => id === 'cost')?.meta.title).toBe(
      'Estimated API-equivalent value at standard prices. Values prefixed with ≥ are lower bounds because some model prices are unavailable.',
    );
    expect(sessionTableColumns.find(({ id }) => id === 'actual')?.meta.title).toBe(
      'Amount reported as charged by collectors. Sessions without a reported amount fall back to the API-equivalent estimate.',
    );
    expect(sessionTableColumns.find(({ id }) => id === 'quota')?.meta.title).toBe(
      'Cursor export value covered by the subscription quota',
    );
    expect(sessionTableColumns.find(({ id }) => id === 'rtkSaved')?.meta.title).toBe(
      'RTK saved-token percentage; hover a cell for matched command details',
    );
    const unavailableRow = { ...syntheticSessionRow(8), usageUnavailable: true };
    for (const id of [
      'tokIn',
      'tokOut',
      'cache',
      'tokCw',
      'fresh',
      'total',
      'cost',
      'actual',
      'quota',
      'calls',
      'tools',
    ] as const) {
      expect(projectSessionCell(unavailableRow, id, ''), id).toMatchObject({
        kind: 'value',
        label: '—',
        title: USAGE_UNAVAILABLE_HINT,
      });
    }
    const unavailableTurns = projectSessionCell({ ...unavailableRow, partial: true, turns: 17 }, 'turns', '');
    expect(unavailableTurns).toMatchObject({ kind: 'value', label: '17', title: undefined });
    expect(unavailableTurns).toHaveProperty(
      'provenanceFacts',
      expect.arrayContaining([expect.objectContaining({ label: 'Partial session' })]),
    );
    const rtkRow = {
      ...syntheticSessionRow(9),
      rtkCommandCount: 3,
      rtkInputTokens: 1000,
      rtkOutputTokens: 400,
      rtkSavedTokens: 600,
    };
    expect(projectSessionCell(rtkRow, 'rtkSaved', '')).toHaveProperty(
      'title',
      expect.stringContaining('3 matched RTK commands'),
    );
    const lines = { ...syntheticSessionRow(9), lineDelta: 4, linesAdded: 12, linesDeleted: 8 };
    expect(sessionTableColumns.find(({ id }) => id === 'lines')?.meta.format(lines)).toBe('+12/-8');
    expect(
      sessionTableColumns
        .find(({ id }) => id === 'lines')
        ?.meta.format({ ...lines, lineDelta: null, linesAdded: 12, linesDeleted: 8 }),
    ).toBe('—');
  });

  test('starts text sorts ascending while dates, metrics, and flags start descending', () => {
    for (const id of ['session', 'harness', 'machine', 'provider', 'project', 'model'] as const) {
      expect(sessionSortDescendingByDefault(id), id).toBe(false);
    }
    for (const id of ['date', 'tokIn', 'cost', 'duration', 'partial'] as const) {
      expect(sessionSortDescendingByDefault(id), id).toBe(true);
    }
    expect(sessionSortForColumnChange([{ desc: true, id: 'date' }], 'project')).toEqual([
      { desc: true, id: 'project' },
    ]);
    expect(sessionSortForColumnChange([{ desc: false, id: 'date' }], 'cost')).toEqual([{ desc: false, id: 'cost' }]);
    expect(shouldSelectSessionRowForKey('Enter', false)).toBe(true);
    expect(shouldSelectSessionRowForKey(' ', true)).toBe(false);
  });

  test('stops row activation before applying an exact field filter', () => {
    const calls: string[] = [];
    applySessionFieldFilter(
      { stopPropagation: () => calls.push('stop') },
      (field, value) => calls.push(`${field}:${value}`),
      'project',
      'project-seven',
    );
    expect(calls).toEqual(['stop', 'project:project-seven']);
  });
});

describe('bounded session virtualization', () => {
  test('keeps the 5,000-row desktop and mobile DOM windows within fixed budgets', () => {
    const rows = syntheticSessionRows(5000);
    for (const mode of ['desktop', 'mobile'] as const) {
      const first = projectSessionVirtualRows({ mode, rows, scrollTop: 0, viewportHeight: 520 });
      const middle = projectSessionVirtualRows({
        mode,
        rows,
        scrollTop: sessionVirtualBudgets[mode].rowHeight * 2500,
        viewportHeight: 520,
      });
      const end = projectSessionVirtualRows({
        mode,
        rows,
        scrollTop: Number.MAX_SAFE_INTEGER,
        viewportHeight: 520,
      });

      expect(first.rows.length).toBeLessThanOrEqual(sessionVirtualBudgets[mode].maxRows);
      expect(middle.rows.length).toBeLessThanOrEqual(sessionVirtualBudgets[mode].maxRows);
      expect(end.rows.length).toBeLessThanOrEqual(sessionVirtualBudgets[mode].maxRows);
      expect(first.rows[0]?.index).toBe(0);
      expect(end.endIndex).toBe(5000);
      expect(first.topHeight).toBe(0);
      expect(end.bottomHeight).toBe(0);
    }
  });

  test('prefetches automatically only near the active top-level window end', () => {
    expect(
      isSessionPagePrefetchRequired({
        endIndex: 88,
        hasMore: true,
        loading: false,
        mode: 'desktop',
        rowCount: 100,
      }),
    ).toBe(true);
    expect(
      isSessionPagePrefetchRequired({
        endIndex: 50,
        hasMore: true,
        loading: false,
        mode: 'desktop',
        rowCount: 100,
      }),
    ).toBe(false);
    expect(
      isSessionPagePrefetchRequired({
        endIndex: 100,
        hasMore: true,
        loading: true,
        mode: 'mobile',
        rowCount: 100,
      }),
    ).toBe(false);
  });
});

describe('session row text selection guard', () => {
  const row = { nodeName: 'TR' } as unknown as Node;
  const firstTitle = { nodeName: '#text' } as unknown as Node;
  const otherTitle = { nodeName: '#text' } as unknown as Node;
  interface SelectionShape {
    readonly collapsed?: boolean;
    readonly endOffset?: number;
    readonly inRow?: boolean;
    readonly node?: Node;
  }
  const selection = (
    text: string,
    options: SelectionShape = {},
  ): NonNullable<Parameters<typeof isTextSelectionGesture>[0]> => ({
    anchorNode: options.node ?? firstTitle,
    anchorOffset: 0,
    containsNode: (node) => node === row && (options.inRow ?? true),
    focusNode: options.node ?? firstTitle,
    focusOffset: options.endOffset ?? text.length,
    isCollapsed: options.collapsed ?? false,
    toString: () => text,
  });

  test('a click with no selection opens the row', () => {
    expect(isTextSelectionGesture(null, row, null)).toBe(false);
    expect(isTextSelectionGesture(selection('', { collapsed: true }), row, null)).toBe(false);
  });

  test('a whitespace-only selection does not count as copying text', () => {
    expect(isTextSelectionGesture(selection(' \n\t'), row, null)).toBe(false);
  });

  test('a selection outside the row does not hold the row back', () => {
    expect(isTextSelectionGesture(selection('Other row title', { inRow: false }), row, null)).toBe(false);
  });

  test('a click on a selection that existed before the press is a plain click', () => {
    // Chrome keeps a selection under the pointer until the click, so the press snapshot decides.
    const atPress = snapshotSelection(selection('Session title'));
    expect(isTextSelectionGesture(selection('Session title'), row, atPress)).toBe(false);
    expect(isTextSelectionGesture(selection('Session title, extended'), row, atPress)).toBe(true);
  });

  test('the same text selected over another range is a copy gesture', () => {
    // Two rows often share a title, model or project: equal text is not the same selection.
    const atPress = snapshotSelection(selection('continue'));
    expect(isTextSelectionGesture(selection('continue', { node: otherTitle }), row, atPress)).toBe(true);
  });

  test('the press snapshot copies the selection, which the browser keeps changing', () => {
    let focusNode = firstTitle;
    const live = {
      ...selection('Session title'),
      get focusNode() {
        return focusNode;
      },
    };
    const atPress = snapshotSelection(live);
    focusNode = otherTitle;
    expect(isTextSelectionGesture(live, row, atPress)).toBe(true);
  });

  test('text selected in the row is a copy gesture, not an open', () => {
    expect(isTextSelectionGesture(selection('Session title'), row, null)).toBe(true);
    expect(isTextSelectionGesture(selection('Session title'), row, snapshotSelection(null))).toBe(true);
  });
});
