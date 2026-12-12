import { describe, expect, test } from 'bun:test';
import type { Row } from '@ai-usage/report-core/types';
import type { Args } from './cli';
import { renderAnalytics } from './render/analytics';
import { setColor } from './render/colors';
import { renderTable } from './render/table';
import { prepareUsageReport, renderUsageReport, renderWarningsForStderr } from './report';

/** A `$API` cell holding only `?` right before the session label. */
const UNPRICED_COST_CELL_PATTERN = / \? +no known price$/;
/** A dollar figure cut by the column's ellipsis. */
const TRUNCATED_COST_PATTERN = /\$[\d.]*…/;
const RED_BOLD = '\x1b[1;31m';
const GREY = '\x1b[90m';
const RESET = '\x1b[0m';

const args = (overrides: Partial<Args> = {}): Args => ({
  since: null,
  harness: null,
  project: null,
  limit: null,
  minTokens: 1,
  format: 'table',
  cursor: true,
  color: false,
  wide: false,
  sort: 'date',
  stored: false,
  ...overrides,
});

const row = (name: string, overrides: Partial<Row> = {}): Row => ({
  date: new Date('2026-01-01T00:00:00.000Z'),
  endDate: new Date('2026-01-01T00:01:00.000Z'),
  harness: 'Codex',
  provider: 'Codex API',
  name,
  model: 'gpt-5.3-codex',
  project: 'ai-usage',
  tokIn: 10,
  tokOut: 5,
  tokCr: 0,
  tokCw: 0,
  costActual: 0.1,
  costApprox: 0.1,
  costKnown: true,
  calls: 1,
  durationMs: 60_000,
  turns: 1,
  tools: 0,
  linesAdded: null,
  linesDeleted: null,
  ...overrides,
});

describe('Usage row report lifecycle', () => {
  test('filters by active date/project/min tokens and sorts through one seam', () => {
    const report = prepareUsageReport(
      [
        row('old', { endDate: new Date('2025-12-31T00:00:00.000Z') }),
        row('tiny', { tokIn: 0, tokOut: 0 }),
        row('unavailable', {
          endDate: new Date('2026-01-02T00:00:00.000Z'),
          tokIn: 0,
          tokOut: 0,
          usageUnavailable: true,
          costKnown: false,
          costActual: null,
        }),
        row('other project', { project: 'other', endDate: new Date('2026-01-02T00:00:00.000Z') }),
        row('kept lower cost', { endDate: new Date('2026-01-02T00:00:00.000Z'), costApprox: 1 }),
        row('kept higher cost', { endDate: new Date('2026-01-03T00:00:00.000Z'), costApprox: 5 }),
      ],
      args({
        since: new Date('2026-01-01T12:00:00.000Z'),
        project: 'ai',
        minTokens: 1,
        sort: 'cost',
      }),
    );

    expect(report.rows.map((item) => item.name)).toEqual(['kept higher cost', 'kept lower cost', 'unavailable']);
  });

  test('payload format emits the full report payload as JSON for the dev server', () => {
    const output = renderUsageReport(
      [row('a'), row('b')],
      args({ format: 'payload', limit: 1 }),
      {
        example: { rows: [{ key: 'abc123' }] },
      },
      [{ harness: 'opencode', operation: 'sqlite.all', message: 'Failed to read OpenCode history' }],
    );
    const payload = JSON.parse(output);

    expect(payload.rows).toHaveLength(2);
    expect(payload.tableRows).toHaveLength(1);
    expect(payload.filters.limit).toBe(1);
    expect(typeof payload.generatedAt).toBe('string');
    expect(payload.analytics.sessionCount).toBe(2);
    expect(payload.warnings[0].message).toBe('Failed to read OpenCode history');
    expect(payload.facets.example.rows[0].key).toBe('abc123');
  });

  test('limit affects table rows while analytics rows remain complete', () => {
    const report = prepareUsageReport([row('a'), row('b')], args({ limit: 1 }));

    expect(report.tableRows).toHaveLength(1);
    expect(report.rows).toHaveLength(2);
    expect(report.omittedRows).toBe(1);
    expect(renderUsageReport([row('a'), row('b')], args({ limit: 1 }))).toContain('analytics below cover all 2');
  });

  test('terminal analytics present the known API subtotal as a lower bound', () => {
    setColor(false);
    const rows = [
      row('fully priced', { costApprox: 10 }),
      row('partially priced', {
        costActual: null,
        costApprox: 4,
        costKnown: false,
        model: 'gpt-5.4-high',
        modelSegments: [
          { costApprox: 4, costKnown: true, model: 'gpt-5.4-high', tokCr: 0, tokCw: 0, tokIn: 10, tokOut: 0 },
          { costApprox: 0, costKnown: false, model: 'gpt-5.4-fast', tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 5 },
        ],
        models: ['gpt-5.4-high', 'gpt-5.4-fast'],
      }),
      row('no known price', { costActual: null, costApprox: 0, costKnown: false, model: 'unknown-model' }),
    ];

    const output = renderUsageReport(rows, args());
    const tableRow = (title: string, key: string) => {
      const section = output.slice(output.indexOf(title));
      return section.split('\n').find((line) => line.startsWith(key)) ?? '';
    };

    expect(output).toContain('~API total ≥ $14.00');
    expect(tableRow('By provider', 'Codex API')).toContain('≥ $14.00');
    expect(tableRow('By harness', 'Codex')).toContain('≥ $14.00');
    expect(tableRow('By model', 'unknown-model')).toContain('–');
    expect(tableRow('By model', 'unknown-model')).not.toContain('$0.00');
    expect(output).not.toContain('sums priced sessions only');
    expect(output).toContain('≥ marks a known subtotal');
  });

  test('terminal session table marks a partially priced session with its known subtotal', () => {
    setColor(false);
    const rows = [
      row('fully priced', { costApprox: 10, endDate: new Date('2026-01-04T00:00:00.000Z') }),
      row('partially priced', {
        costActual: null,
        costApprox: 123.45,
        costKnown: false,
        endDate: new Date('2026-01-03T00:00:00.000Z'),
        model: 'gpt-5.4-high',
        modelSegments: [
          { costApprox: 123.45, costKnown: true, model: 'gpt-5.4-high', tokCr: 0, tokCw: 0, tokIn: 10, tokOut: 0 },
          { costApprox: 0, costKnown: false, model: 'gpt-5.4-fast', tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 5 },
        ],
        models: ['gpt-5.4-high', 'gpt-5.4-fast'],
      }),
      row('no known price', {
        costActual: null,
        costApprox: 0,
        costKnown: false,
        endDate: new Date('2026-01-02T00:00:00.000Z'),
        model: 'unknown-model',
      }),
      row('history-only', {
        costActual: null,
        costKnown: false,
        endDate: new Date('2026-01-01T12:00:00.000Z'),
        tokCr: 0,
        tokCw: 0,
        tokIn: 0,
        tokOut: 0,
        usageUnavailable: true,
      }),
    ];

    const output = renderUsageReport(rows, args({ minTokens: 0 }));
    const sessionLine = (name: string) =>
      output
        .split('\n')
        .map((line) => line.trimEnd())
        .find((line) => line.endsWith(name) && line.startsWith('2026-')) ?? '';

    expect(sessionLine('fully priced')).toContain('$10.00');
    expect(sessionLine('partially priced')).toContain('≥ $123.45');
    expect(sessionLine('no known price')).toMatch(UNPRICED_COST_CELL_PATTERN);
    expect(sessionLine('no known price')).not.toContain('$');
    expect(sessionLine('history-only')).toContain('n/a');
    expect(sessionLine('history-only')).not.toContain('$');
  });

  test('terminal session table keeps every digit of a large known subtotal', () => {
    setColor(false);
    const partial = (name: string, knownCost: number) =>
      row(name, {
        costActual: null,
        costApprox: knownCost,
        costKnown: false,
        model: 'gpt-5.4-high',
        modelSegments: [
          { costApprox: knownCost, costKnown: true, model: 'gpt-5.4-high', tokCr: 0, tokCw: 0, tokIn: 10, tokOut: 0 },
          { costApprox: 0, costKnown: false, model: 'gpt-5.4-fast', tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 5 },
        ],
        models: ['gpt-5.4-high', 'gpt-5.4-fast'],
      });
    const output = renderTable([
      partial('ten thousand', 10_000.45),
      partial('a million', 1_234_567.89),
      row('exact', { costApprox: 2_345_678.9 }),
    ]);
    const lines = output.split('\n');

    expect(output).toContain('≥ $10000.45');
    expect(output).toContain('≥ $1234567.89');
    expect(output).toContain('$2345678.90');
    expect(output).not.toMatch(TRUNCATED_COST_PATTERN);
    expect(new Set(lines.map((line) => line.length)).size).toBe(1);
  });

  test('terminal session table colours a known subtotal by its amount, not as an unknown cost', () => {
    setColor(true);
    try {
      const output = renderTable([
        row('partially priced', {
          costActual: null,
          costApprox: 123.45,
          costKnown: false,
          model: 'gpt-5.4-high',
          modelSegments: [
            { costApprox: 123.45, costKnown: true, model: 'gpt-5.4-high', tokCr: 0, tokCw: 0, tokIn: 10, tokOut: 0 },
            { costApprox: 0, costKnown: false, model: 'gpt-5.4-fast', tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 5 },
          ],
          models: ['gpt-5.4-high', 'gpt-5.4-fast'],
        }),
        row('no known price', { costActual: null, costApprox: 0, costKnown: false, model: 'unknown-model' }),
        row('history-only', { costActual: null, costKnown: false, usageUnavailable: true }),
      ]);

      expect(output).toContain(`${RED_BOLD} ≥ $123.45${RESET}`);
      expect(output).toContain(`${GREY}         ?${RESET}`);
      expect(output).toContain(`${GREY}       n/a${RESET}`);
    } finally {
      setColor(false);
    }
  });

  test('normalizes lineage before CLI filtering and serialization', () => {
    const parent = row('parent', {
      source: { harnessKey: 'codex', sourceSessionId: 'parent' },
    } as Partial<Row>);
    const child = row('child', {
      source: { harnessKey: 'codex', sourceSessionId: 'child', parentSourceSessionId: 'parent' },
    } as Partial<Row>);

    const report = prepareUsageReport([child, parent], args());
    const payload = JSON.parse(renderUsageReport([child, parent], args({ format: 'payload' })));

    expect(
      (report.rows[0] as Row & { source?: { rootSourceSessionId?: string | null } }).source?.rootSourceSessionId,
    ).toBe('parent');
    expect(payload.rows[0].source.rootSourceSessionId).toBe('parent');
  });

  test('terminal table displays the active date used by filters and sort', () => {
    const output = renderUsageReport(
      [
        row('cross-midnight', {
          date: new Date('2026-04-23T23:55:00.000Z'),
          endDate: new Date('2026-04-24T00:05:00.000Z'),
        }),
      ],
      args(),
    );

    expect(output).toContain('2026-04-24 00:05');
    expect(output).not.toContain('2026-04-23 23:55');
  });

  test('terminal table keeps unavailable usage out of the session label', () => {
    const output = renderUsageReport(
      [
        row('history-only', {
          tokIn: 0,
          tokOut: 0,
          tokCr: 0,
          tokCw: 0,
          costActual: null,
          costKnown: false,
          usageUnavailable: true,
        }),
      ],
      args(),
    );

    expect(output).toContain('n/a');
    expect(output).toContain('history-only');
    expect(output).not.toContain('history-only (usage unavailable)');
    expect(output).toContain('usage unavailable = session found in prompt history');
  });

  test('terminal report includes local history warnings', () => {
    const output = renderUsageReport([row('a')], args(), undefined, [
      { harness: 'cursor', operation: 'parseCursorCsv', message: 'Failed to import Cursor CSV usage export' },
    ]);

    expect(output).toContain('Warnings:');
    expect(output).toContain('cursor: Failed to import Cursor CSV usage export');
  });

  test('json and csv warnings use stderr side channel', () => {
    const warnings = [{ harness: 'opencode', operation: 'sqlite.all', message: 'Failed to read OpenCode history' }];
    const jsonOutput = renderUsageReport([row('a')], args({ format: 'json' }), undefined, warnings);

    expect(JSON.parse(jsonOutput)).toHaveLength(1);
    expect(jsonOutput).not.toContain('Warnings:');
    expect(renderWarningsForStderr(args({ format: 'json' }), warnings)).toContain('opencode: Failed to read');
    expect(renderWarningsForStderr(args({ format: 'csv' }), warnings)).toContain('opencode: Failed to read');
    expect(renderWarningsForStderr(args(), warnings)).toBe('');
  });
});

describe('Data analysis API values', () => {
  const zeroTokenUnpriced = (name: string) =>
    row(name, {
      costActual: null,
      costApprox: 0,
      costKnown: false,
      harness: 'Claude Code',
      model: 'usage unavailable',
      provider: 'Anthropic',
      tokIn: 0,
      tokOut: 0,
      usageUnavailable: true,
    });
  const tokenedUnpriced = row('tokens without a price', {
    costActual: null,
    costApprox: 0,
    costKnown: false,
    model: 'unpriced-model',
  });
  // A row starts with its padded key, so two spaces end the key and `Codex` never matches `Codex API`.
  const lineOf = (output: string, key: string) =>
    output.split('\n').find((line) => line.trimStart().startsWith(`${key}  `)) ?? '';

  test('prints an exact total and group values when the unpriced sessions recorded no tokens', () => {
    setColor(false);
    const output = renderAnalytics([
      row('priced codex', { costApprox: 2 }),
      row('priced claude', { costApprox: 1, harness: 'Claude Code', model: 'claude-opus-4-6', provider: 'Anthropic' }),
      zeroTokenUnpriced('history only'),
    ]);

    expect(output).toContain('~API total $3.00 ·');
    expect(output).toContain('median $1.50/sess');
    expect(output).toContain('(1 unpriced)');
    expect(lineOf(output, 'Claude Code')).toContain(' $1.00 ');
    expect(lineOf(output, 'Claude Code')).not.toContain('≥');
    expect(lineOf(output, 'Anthropic')).toContain(' $1.00 ');
    expect(lineOf(output, 'Anthropic')).not.toContain('≥');
  });

  test('keeps a lower bound where a session has tokens on a model without a price', () => {
    setColor(false);
    const output = renderAnalytics([row('priced codex', { costApprox: 2 }), tokenedUnpriced]);

    expect(output).toContain('~API total ≥ $2.00 ·');
    expect(lineOf(output, 'Codex')).toContain('≥ $2.00');
    expect(lineOf(output, 'Codex API')).toContain('≥ $2.00');
    expect(lineOf(output, 'unpriced-model')).toContain(' – ');
  });

  test('greys a group value only when nothing of a partially measured group is priced', () => {
    setColor(true);
    try {
      const output = renderAnalytics([
        tokenedUnpriced,
        row('priced claude', {
          costApprox: 0,
          harness: 'Claude Code',
          model: 'claude-opus-4-6',
          provider: 'Anthropic',
        }),
        zeroTokenUnpriced('history only'),
      ]);
      // The \x1b[90m grey marks an unknown value; a zero-token unpriced session leaves a $0.00 group plain.
      expect(lineOf(output, '\x1b[36mCodex')).toContain('\x1b[90m');
      expect(lineOf(output, '\x1b[36mClaude Code')).not.toContain('\x1b[90m');
      expect(lineOf(output, '\x1b[36mClaude Code')).toContain('$0.00');
    } finally {
      setColor(false);
    }
  });
});

describe('Data analysis sessions without token counters', () => {
  const codexSource = (sourceSessionId: string, parent: string | null) => ({
    harnessKey: 'codex',
    machineId: 'machine-a',
    machineLabel: 'Machine A',
    ...(parent === null ? {} : { parentSourceSessionId: parent }),
    rootSourceSessionId: 'codex-root',
    sourceSessionId,
  });
  const withoutUsage = {
    costActual: null,
    costApprox: 0,
    tokCr: 0,
    tokCw: 0,
    tokIn: 0,
    tokOut: 0,
    usageUnavailable: true,
  };
  const codexRoot = { ...row('codex-root', { costApprox: 2 }), source: codexSource('codex-root', null) };
  // A Codex fork whose usage its root owns: covered while the root is in the same total or group.
  const coveredFork = { ...row('codex-fork', withoutUsage), source: codexSource('codex-fork', 'codex-root') };
  const promptHistory = (name: string) =>
    row(name, {
      ...withoutUsage,
      costKnown: false,
      harness: 'Claude Code',
      model: 'usage unavailable',
      provider: 'Anthropic',
    });
  const dimLines = (output: string) =>
    output.split('\n').filter((line) => line.includes('sessions without token counters'));

  test('prints the total and each harness and provider group with sessions without token counters', () => {
    setColor(false);
    const output = renderAnalytics([
      codexRoot,
      coveredFork,
      row('codex-child', { ...withoutUsage }),
      promptHistory('history one'),
      promptHistory('history two'),
    ]);

    expect(dimLines(output)).toEqual([
      '  3 of 5 sessions without token counters',
      '  Codex API: 1 of 3 sessions without token counters',
      '  Anthropic: 2 of 2 sessions without token counters',
      '  Codex: 1 of 3 sessions without token counters',
      '  Claude Code: 2 of 2 sessions without token counters',
    ]);
    // The totals line comes first, right under the totals; a group with no measured session keeps its n/a.
    const lines = output.split('\n');
    expect(lines[lines.findIndex((line) => line.includes('~API total')) + 1]).toBe(
      '  3 of 5 sessions without token counters',
    );
    expect(lines.find((line) => line.trimStart().startsWith('Claude Code  '))).toContain('n/a');
  });

  test('prints nothing when every session has token counters or its root holds its usage', () => {
    setColor(false);
    expect(dimLines(renderAnalytics([codexRoot, coveredFork, row('priced')]))).toEqual([]);
    // Without its root, the fork's zeros are a missing measurement.
    expect(dimLines(renderAnalytics([coveredFork, row('priced')]))).toEqual([
      '  1 of 2 sessions without token counters',
      '  Codex API: 1 of 2 sessions without token counters',
      '  Codex: 1 of 2 sessions without token counters',
    ]);
  });
});
