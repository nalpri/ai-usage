import { calculateAnalytics } from '@ai-usage/report-core/analytics';
import type { SerializedRow, UsageReportPayload } from '@ai-usage/report-core/report-data';

const demoRows: SerializedRow[] = [
  {
    date: '2026-06-11T08:00:00.000Z',
    endDate: '2026-06-11T09:42:00.000Z',
    activeDate: '2026-06-11T09:42:00.000Z',
    harness: 'Codex',
    provider: 'Codex API',
    name: 'Build report UI',
    sessionLabel: 'Build report UI',
    model: 'gpt-5.3-codex',
    origin: 'human',
    project: 'ai-usage',
    subagent: false,
    tokIn: 62_000,
    tokOut: 9400,
    tokCr: 130_000,
    tokCw: 2100,
    tokenTotal: 203_500,
    freshTokens: 73_500,
    costActual: 3.2,
    costApprox: 3.2,
    costKnown: true,
    calls: 18,
    durationMs: 6_120_000,
    turns: 22,
    tools: 64,
    linesAdded: 860,
    linesDeleted: 120,
    lineDelta: 980,
    source: {
      harnessKey: 'codex',
      // A `codex exec` run: the Sessions table marks it "Non-interactive" (ADR 0110).
      launchMode: 'exec',
      machineId: 'fixture-machine',
      machineLabel: 'Fixture Machine',
      rootSourceSessionId: 'campaign-root',
      sourceSessionId: 'campaign-root',
    },
  },
  {
    date: '2026-06-10T18:15:00.000Z',
    endDate: '2026-06-10T18:44:00.000Z',
    activeDate: '2026-06-10T18:44:00.000Z',
    harness: 'Claude',
    provider: 'Claude sub',
    name: 'Review analytics model',
    sessionLabel: 'Review analytics model',
    model: 'claude-sonnet-4.5',
    origin: 'subagent',
    project: 'ai-usage',
    tokIn: 28_000,
    tokOut: 4600,
    tokCr: 44_000,
    tokCw: 0,
    tokenTotal: 76_600,
    freshTokens: 32_600,
    // `costKnown: true` asserts the API-equivalent value is measured, so it cannot pair with a zero
    // `costApprox`: the report then reads "100% pricing coverage" beside "$0.00" for 76.6k tokens,
    // which no reader can tell apart from an unpriced model. 0.17 is what the pricing table charges
    // for these counts. Keeping `costActual: 0` makes this the subscription-covered case, where the
    // estimate and the charged amount legitimately differ.
    costActual: 0,
    costApprox: 0.17,
    costKnown: true,
    calls: 9,
    durationMs: 1_740_000,
    turns: 11,
    tools: 18,
    linesAdded: null,
    linesDeleted: null,
    lineDelta: null,
    subagent: false,
    source: {
      harnessKey: 'codex',
      machineId: 'fixture-machine',
      machineLabel: 'Fixture Machine',
      parentSourceSessionId: 'campaign-root',
      rootSourceSessionId: 'campaign-root',
      sourceSessionId: 'campaign-child',
    },
  },
  {
    date: '2026-05-25T13:05:00.000Z',
    endDate: '2026-05-25T14:18:00.000Z',
    activeDate: '2026-05-25T14:18:00.000Z',
    harness: 'OpenCode',
    provider: 'OpenCode',
    name: 'Tune collector fixtures',
    sessionLabel: 'Tune collector fixtures',
    model: 'qwen3-coder',
    origin: 'classifier',
    project: 'ai-usage',
    tokIn: 41_000,
    tokOut: 7800,
    tokCr: 72_000,
    tokCw: 0,
    tokenTotal: 120_800,
    freshTokens: 48_800,
    costActual: 0.84,
    costApprox: 0.84,
    costKnown: true,
    calls: 12,
    durationMs: 4_380_000,
    turns: 16,
    tools: 27,
    linesAdded: 220,
    linesDeleted: 45,
    lineDelta: 265,
    source: {
      harnessKey: 'codex',
      machineId: 'fixture-machine',
      machineLabel: 'Fixture Machine',
      parentSourceSessionId: 'campaign-root',
      rootSourceSessionId: 'campaign-root',
      sourceSessionId: 'opencode-classifier',
    },
  },
  {
    date: '2026-04-12T09:20:00.000Z',
    endDate: '2026-04-12T10:05:00.000Z',
    activeDate: '2026-04-12T10:05:00.000Z',
    harness: 'Cursor',
    provider: 'Cursor local',
    name: 'Explore report sketch',
    sessionLabel: 'Explore report sketch',
    model: 'cursor-agent',
    originProvenance: 'origin-unsupported',
    project: 'ai-usage',
    tokIn: 19_000,
    tokOut: 2600,
    tokCr: 31_000,
    tokCw: 0,
    tokenTotal: 52_600,
    freshTokens: 21_600,
    costActual: null,
    costApprox: 0,
    costKnown: false,
    calls: 6,
    durationMs: 2_700_000,
    turns: 8,
    tools: 9,
    linesAdded: null,
    linesDeleted: null,
    lineDelta: null,
    source: {
      harnessKey: 'cursor',
      machineId: 'fixture-machine-secondary',
      machineLabel: 'Fixture Machine Secondary',
      sourceSessionId: 'cursor-fixture',
    },
    partial: true,
  },
];

const withoutOrigin = (
  sourceRow: SerializedRow,
  overrides: Pick<SerializedRow, 'activeDate' | 'date' | 'endDate' | 'name' | 'originProvenance' | 'sessionLabel'>,
): SerializedRow => {
  const { origin: _origin, source: _source, ...unclassifiedRow } = sourceRow;
  return { ...unclassifiedRow, ...overrides };
};

demoRows.push(
  {
    ...withoutOrigin(demoRows[2]!, {
      activeDate: '2026-05-24T14:18:00.000Z',
      date: '2026-05-24T13:05:00.000Z',
      endDate: '2026-05-24T14:18:00.000Z',
      name: 'Inspect OpenCode root',
      originProvenance: 'origin-absent',
      sessionLabel: 'Inspect OpenCode root',
    }),
    // The report tells three price states apart, and `zero` means "the price is known and it is
    // nothing". Only a free model produces that honestly — `minTokens` filters an empty session out,
    // and any billed model with real tokens is `measured`. `glm-4.7-flash` is priced FREE in the
    // pricing table, so $0.00 at 100% coverage is a true statement about this session. OpenCode
    // routing one session to a free model and another to a billed one is the realistic shape.
    costActual: 0,
    costApprox: 0,
    costKnown: true,
    model: 'glm-4.7-flash',
  },
  {
    ...withoutOrigin(demoRows[1]!, {
      activeDate: '2026-06-09T18:44:00.000Z',
      date: '2026-06-09T18:15:00.000Z',
      endDate: '2026-06-09T18:44:00.000Z',
      name: 'Recover Claude history',
      originProvenance: 'origin-degraded',
      sessionLabel: 'Recover Claude history',
    }),
    source: {
      harnessKey: 'claude',
      // An interactive launch is the common case and shows no label.
      launchMode: 'interactive',
      machineId: 'fixture-machine',
      machineLabel: 'Fixture Machine',
      rootSourceSessionId: 'claude-history-fallback',
      sourceSessionId: 'claude-history-fallback',
    },
  },
);

const demoRowsForAnalytics = () =>
  demoRows.map((row) => ({
    ...row,
    date: row.date ? new Date(row.date) : null,
    endDate: row.endDate ? new Date(row.endDate) : null,
  }));

export const demoReportPayload: UsageReportPayload = {
  generatedAt: '2026-06-11T12:00:00.000Z',
  filters: {
    since: null,
    project: null,
    limit: 12,
    minTokens: 1,
    sort: 'cost',
  },
  rows: demoRows,
  tableRows: demoRows,
  timeZone: 'UTC',
  omittedRows: 0,
  analytics: calculateAnalytics(demoRowsForAnalytics(), new Date('2026-06-11T12:00:00.000Z').getTime()),
};
