import { describe, expect, test } from 'bun:test';
import {
  analyticsBreakdownCsv,
  type ProjectBreakdownExportGroup,
  projectBreakdownCsv,
  reportCsvFilename,
  serializedRowsToCSV,
  usageRowCsvColumns,
} from './csv';
import type { FocusedBreakdownGroup } from './focused-report-query';
import { apiPriceMeasurement } from './provenance';
import { serializeUsageRow } from './report-data';
import type { UsageRow } from './types';

const baseRow: UsageRow = {
  date: new Date('2026-06-01T10:00:00.000Z'),
  endDate: new Date('2026-06-01T10:30:00.000Z'),
  harness: 'Claude Code',
  provider: 'Claude API',
  name: 'session-1',
  model: 'claude-opus',
  project: 'ai-usage',
  tokIn: 100,
  tokOut: 50,
  tokCr: 10,
  tokCw: 5,
  costActual: null,
  costApprox: 1.234_56,
  costKnown: true,
  calls: 3,
  durationMs: null,
  turns: 7,
  tools: 2,
  linesAdded: 12,
  linesDeleted: 4,
};

describe('usage row CSV projection', () => {
  test('is the single column source: header has every column once', () => {
    const csv = serializedRowsToCSV([serializeUsageRow(baseRow)]);
    const header = csv.split('\n')[0]?.split(',');
    expect(header).toEqual(usageRowCsvColumns.map((column) => column.header));
    expect(header).toContain('fresh_tokens');
    expect(header).toContain('line_delta');
  });

  test('escapes commas, quotes, and newlines in cell values', () => {
    const csv = serializedRowsToCSV([serializeUsageRow({ ...baseRow, name: 'a, "quoted"\nsession' })]);
    const body = csv.split('\n').slice(1).join('\n');
    expect(body).toContain('"a, ""quoted""\nsession"');
  });

  test('formats cost and renders nullable cells as empty strings', () => {
    const csv = serializedRowsToCSV([serializeUsageRow(baseRow)]);
    const cells = csv.split('\n')[1]?.split(',') ?? [];
    const approxIndex = usageRowCsvColumns.findIndex((column) => column.header === 'cost_approx_api');
    const durationIndex = usageRowCsvColumns.findIndex((column) => column.header === 'duration_ms');
    expect(cells[approxIndex]).toBe('1.2346');
    expect(cells[durationIndex]).toBe('');
  });

  test('neutralizes spreadsheet formulas in textual cells without changing numeric cells', () => {
    const serialized = serializeUsageRow({
      ...baseRow,
      costActual: -1,
      costApprox: -1,
      harness: '-dangerous-harness',
      models: ['@SUM(A1:A2)'],
      name: '=HYPERLINK("https://example.test")',
      project: '+cmd',
    });
    const cells = serializedRowsToCSV([serialized]).split('\n')[1]?.split(',') ?? [];
    const cellFor = (header: (typeof usageRowCsvColumns)[number]['header']) =>
      cells[usageRowCsvColumns.findIndex((column) => column.header === header)];

    expect(cellFor('harness')).toBe("'-dangerous-harness");
    expect(cellFor('models')).toBe("'@SUM(A1:A2)");
    expect(cellFor('project')).toBe("'+cmd");
    expect(cellFor('session')).toStartWith('"\'=HYPERLINK');
    expect(cellFor('cost_actual')).toBe('-1');
    expect(cellFor('cost_approx_api')).toBe('-1.0000');
  });

  test('names a downloaded file by dimension and capture day, sessions included', () => {
    expect(reportCsvFilename('sessions', '2026-08-20T18:45:00.000Z')).toBe('ai-usage-sessions-2026-08-20.csv');
    expect(reportCsvFilename('projects', '2026-08-20T18:45:00.000Z')).toBe('ai-usage-projects-2026-08-20.csv');
  });
});

describe('Breakdown CSV measurement', () => {
  const measured = apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 1.25 });
  const partial = apiPriceMeasurement({ costKnown: false, freshTokens: 9, knownCost: 1.25 });
  const breakdownGroup = (overrides: Partial<FocusedBreakdownGroup>): FocusedBreakdownGroup => ({
    ambiguous: 0,
    cache: 5,
    cacheHitPct: 33.333,
    costPer100Lines: null,
    costPercent: 100,
    costPerSession: 1.25,
    costSum: 1.25,
    fresh: 10,
    harness: 'Claude Code',
    inp: 10,
    key: 'Claude Code',
    lineCount: 0,
    linesA: 0,
    linesD: 0,
    medianCost: 1.25,
    priceMeasurement: measured,
    priced: 1,
    provider: 'Anthropic',
    sessions: 2,
    tools: 4,
    turns: 3,
    unmeasuredSessions: 1,
    unpriced: 1,
    unpricedFreshTokens: 0,
    usageUnavailable: 1,
    ...overrides,
  });
  const projectGroup = (overrides: Partial<ProjectBreakdownExportGroup>): ProjectBreakdownExportGroup => ({
    cache: 5,
    cost: 1.25,
    fresh: 10,
    label: 'Project',
    lineMeasurement: { measuredSessions: 2, totalSessions: 2 },
    linesAdded: 7,
    linesDeleted: 2,
    priceMeasurement: measured,
    priced: 1,
    sessions: 2,
    tools: 4,
    turns: 3,
    unmeasuredSessions: 1,
    ...overrides,
  });

  test('prints an exact value for a group whose unpriced sessions have no tokens, and keeps the count', () => {
    // One of two sessions is on a model without a price but has no tokens: the value is exact, the count unchanged.
    expect(analyticsBreakdownCsv([{ group: breakdownGroup({}), label: 'Claude Code' }])).toContain(
      '\r\nClaude Code,2,10,5,33.333,1.25,$1.25,complete,1,2,0,3,4,1\r\n',
    );
    expect(projectBreakdownCsv([projectGroup({})])).toContain(
      '\r\nProject,2,10,5,1.25,$1.25,complete,1,2,7,2,2,2,3,4,1\r\n',
    );
  });

  test('keeps a lower bound for a group with tokens on a model without a price', () => {
    expect(
      analyticsBreakdownCsv([
        { group: breakdownGroup({ priceMeasurement: partial, unpricedFreshTokens: 9 }), label: 'Claude Code' },
      ]),
    ).toContain('\r\nClaude Code,2,10,5,33.333,1.25,≥ $1.25,partial,1,2,9,3,4,1\r\n');
    expect(projectBreakdownCsv([projectGroup({ priceMeasurement: partial })])).toContain(
      '\r\nProject,2,10,5,1.25,≥ $1.25,partial,1,2,7,2,2,2,3,4,1\r\n',
    );
  });

  test('appends the sessions without token counters column, keeping every earlier column in place', () => {
    const analytics = analyticsBreakdownCsv([
      { group: breakdownGroup({ unmeasuredSessions: 0, usageUnavailable: 1 }), label: 'Codex' },
      {
        group: breakdownGroup({
          costSum: 0,
          priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
          priced: 0,
          sessions: 3,
          unmeasuredSessions: 3,
          usageUnavailable: 3,
        }),
        label: 'Claude Code',
      },
    ]);
    expect(analytics.split('\r\n')).toEqual([
      'label,sessions,fresh_tokens,cache_read_tokens,cache_hit_percent,api_value_known,api_value_display,api_value_measurement,fully_priced_sessions,total_sessions,unpriced_fresh_tokens,turns,tools,sessions_without_token_counters',
      // A covered Codex fork leaves the stored usage-unavailable count at 1 and the column at 0.
      'Codex,2,10,5,33.333,1.25,$1.25,complete,1,2,0,3,4,0',
      // A group with no measured session keeps its unavailable reading and says M of M.
      'Claude Code,3,10,5,33.333,0,—,unavailable,0,3,0,3,4,3',
      '',
    ]);
    const projects = projectBreakdownCsv([projectGroup({ unmeasuredSessions: 2 })]);
    expect(projects.split('\r\n')).toEqual([
      'label,sessions,fresh_tokens,cache_read_tokens,api_value_known,api_value_display,api_value_measurement,fully_priced_sessions,total_sessions,lines_added,lines_deleted,line_measured_sessions,line_total_sessions,turns,tools,sessions_without_token_counters',
      'Project,2,10,5,1.25,$1.25,complete,1,2,7,2,2,2,3,4,2',
      '',
    ]);
  });
});
