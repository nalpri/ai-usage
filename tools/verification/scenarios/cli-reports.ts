import type { JsonValue } from '../digest';
import { NO_EFFECTS, type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { codexThread } from './histories';
import { effectsOfActions } from './projections';
import { sharedCases } from './shared-cases';
import { atOnce, cli, stepsOf, textOf } from './step-results';
import { claudeTranscript, MACHINE, machineFiles, UNPRICED_MODEL } from './synthetic';

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

/** Four Sessions in the order of their dates, the latest first. Two have a price and no two spent as much. */
const TODAY = {
  at: '2026-07-15T09:00:00.000Z',
  id: '30000000-0000-4000-8000-000000000001',
  inputTokens: 1000,
  outputTokens: 200,
};
const YESTERDAY = {
  at: '2026-07-14T09:00:00.000Z',
  id: '30000000-0000-4000-8000-000000000002',
  inputTokens: 90_000,
  outputTokens: 4000,
  project: 'gardens',
};
const THREAD = {
  at: '2026-07-13T08:00:00.000Z',
  cachedTokens: 200,
  id: '40000000-0000-4000-8000-000000000001',
  inputTokens: 700,
  outputTokens: 300,
};
const OLD = {
  at: '2026-07-01T09:00:00.000Z',
  id: '30000000-0000-4000-8000-000000000003',
  inputTokens: 2000,
  model: UNPRICED_MODEL,
  outputTokens: 500,
};
const ALL = [TODAY.id, YESTERDAY.id, THREAD.id, OLD.id];

const stored = (...words: readonly string[]) => cli('report', '--stored', ...words);

/** Each way to choose among the Sessions, and which ones are then listed, in that order. */
const SELECTIONS: Readonly<Record<string, { readonly options: readonly string[]; readonly sessions: JsonValue }>> = {
  all: { options: [], sessions: ALL },
  'by cost': { options: ['--sort', 'cost'], sessions: [YESTERDAY.id, TODAY.id, THREAD.id, OLD.id] },
  'by tokens': { options: ['--sort', 'tokens'], sessions: [YESTERDAY.id, OLD.id, TODAY.id, THREAD.id] },
  'of a harness': { options: ['--harness', 'Codex'], sessions: [THREAD.id] },
  'of a project': { options: ['--project', 'GARD'], sessions: [YESTERDAY.id] },
  'of a week': { options: ['--since', '1w'], sessions: [TODAY.id, YESTERDAY.id, THREAD.id] },
  'of some size': { options: ['--min-tokens', '1201'], sessions: [YESTERDAY.id, OLD.id] },
  // It shortens the table a person reads and nothing else.
  'the first two': { options: ['--limit', '2'], sessions: ALL },
};

const VIEWS = {
  colour: stored('--color'),
  csv: stored('--csv'),
  payload: stored('--payload-json', '--since', '1w'),
  short: stored('--limit', '1'),
  table: stored(),
  wide: stored('--wide'),
  without: stored('--no-color'),
};

const WARNED_SOURCE = /! (\w+): /;
const SPACES = /\s+/;
const DATE = /^\d{4}-\d\d-\d\d/;
const TOTAL = /^ {2}\d+ sessions.*? · [^·]+(?= ·)/m;

const FRESH = ['fresh', 'beside-engine'];

const viewOf = (observation: Observation, view: keyof typeof VIEWS): string =>
  textOf(stepsOf(observation, 'stored')[view]);
const isColoured = (observation: Observation, view: keyof typeof VIEWS): boolean => {
  const text = valueAt(stepsOf(observation, 'stored')[view] ?? null, ['stdout']);
  return typeof text === 'string' && text !== Bun.stripANSI(text);
};

const sessionsIn = (output: JsonValue | undefined): JsonValue =>
  Array.isArray(output) ? output.map((row) => valueAt(row, ['source', 'sourceSessionId']) ?? null) : null;

const describeRow = (row: JsonValue): JsonValue => ({
  date: valueAt(row, ['date']) ?? null,
  harness: valueAt(row, ['harness']) ?? null,
  // A price that is not known is not a price of nothing.
  price: valueAt(row, ['costKnown']) === true ? (valueAt(row, ['costApprox']) ?? null) : 'unknown',
  project: valueAt(row, ['project']) ?? null,
  tokens: ['tokIn', 'tokCr', 'tokOut'].map((kind) => valueAt(row, [kind]) ?? null),
});

/** The report of a fresh collection, on either side of the engine: what was printed, and every warning beside it. */
const freshOf = (observation: Observation, action: string): JsonValue => {
  const result =
    action === 'fresh' ? recordOf(observation, action).result : (stepsOf(observation, action).fresh ?? null);
  return {
    sessions: sessionsIn(valueAt(result, ['stdout'])),
    warnings: textOf(result, 'stderr')
      .split('\n')
      .flatMap((line) => WARNED_SOURCE.exec(line)?.[1] ?? []),
  };
};

/** The words of the first line, which name the columns. */
const columnsOf = (table: string): string[] => (table.split('\n')[0] ?? '').split(SPACES).filter(Boolean);
/** The lines of a table that begin with a date. */
const datesIn = (table: string): string[] => table.split('\n').flatMap((line) => DATE.exec(line) ?? []);

const COLUMNS = ['Date', 'Harness', 'Provider', 'Model', 'Project', 'In', 'Out', 'CacheR', 'CacheW', '$API', 'RTK'];
const WIDE_COLUMNS = COLUMNS.with(8, 'Machine').concat('Dur', 'Trn', 'Tool', '±Lines');

const EMPTY_SOURCES = ['claude', 'opencode', 'cursor', 'rtk'];

/** One history in every form the command line gives it, collected by itself, read from the store and asked of an engine. */
export const cliReports: Scenario = {
  cases: [
    ...sharedCases('cli.reports'),
    {
      expected: [
        { harness: 'Claude Code', price: 0.006, project: 'repository', session: TODAY, tokens: [1000, 0, 200] },
        { harness: 'Claude Code', price: 0.33, project: 'gardens', session: YESTERDAY, tokens: [90_000, 0, 4000] },
        { harness: 'Codex', price: 'unknown', project: 'repository', session: THREAD, tokens: [500, 200, 300] },
        { harness: 'Claude Code', price: 'unknown', project: 'repository', session: OLD, tokens: [2000, 0, 500] },
      ].map(({ project, session, ...row }) => ({
        ...row,
        date: session.at,
        project: `${project} — ${MACHINE.label}`,
      })),
      id: 'cli.reports/rows',
      project: (observation) => {
        const rows = valueAt(recordOf(observation, 'fresh').result, ['stdout']);
        return Array.isArray(rows) ? rows.map(describeRow) : null;
      },
    },
    {
      expected: Object.fromEntries(Object.entries(SELECTIONS).map(([name, { sessions }]) => [name, sessions])),
      id: 'cli.reports/selections',
      project: (observation) =>
        Object.fromEntries(
          Object.entries(stepsOf(observation, 'selected')).map(([name, result]) => [
            name,
            sessionsIn(valueAt(result, ['stdout'])),
          ]),
        ),
    },
    {
      expected: {
        columns: [...COLUMNS, 'Session'],
        columnsWhenWide: [...WIDE_COLUMNS, 'Session'],
        dates: ['2026-07-15', '2026-07-14', '2026-07-13', '2026-07-01'],
        datesWhenShort: ['2026-07-15'],
        // What a table leaves out is said, and counted all the same.
        rest: true,
        total: ['  4 sessions (2 unpriced) · ~API total ≥ $0.34'],
      },
      id: 'cli.reports/table',
      project: (observation) => {
        const [short, table, wide] = (['short', 'table', 'wide'] as const).map((view) => viewOf(observation, view));
        const totals = [short, table].map((text) => TOTAL.exec(text ?? '')?.[0] ?? '');
        return {
          columns: columnsOf(table ?? ''),
          columnsWhenWide: columnsOf(wide ?? ''),
          dates: datesIn(table ?? ''),
          datesWhenShort: datesIn(short ?? ''),
          rest: (short ?? '').includes('… 3 more rows'),
          total: [...new Set(totals)],
        };
      },
    },
    {
      // Without a terminal there is no colour unless it is asked for, and colour changes no word.
      expected: { coloured: ['colour'], sameWords: true },
      id: 'cli.reports/colour',
      project: (observation) => {
        const views = ['colour', 'table', 'without'] as const;
        const words = new Set(views.map((view) => viewOf(observation, view)));
        return {
          coloured: views.filter((view) => isColoured(observation, view)),
          sameWords: words.size === 1 && !words.has(''),
        };
      },
    },
    {
      expected: [TODAY, YESTERDAY, THREAD, OLD].map(({ at, inputTokens, outputTokens }) => ({
        cost_known: String(at === TODAY.at || at === YESTERDAY.at),
        date: at,
        machine: MACHINE.label,
        total_tokens: String(inputTokens + outputTokens),
      })),
      id: 'cli.reports/csv',
      project: (observation) => {
        const [header = '', ...lines] = viewOf(observation, 'csv').trimEnd().split('\n');
        const columns = header.split(',');
        return lines.map((line) => {
          const cells = line.split(',');
          return Object.fromEntries(
            ['cost_known', 'date', 'machine', 'total_tokens'].map((name) => [
              name,
              cells[columns.indexOf(name)] ?? '<absent>',
            ]),
          );
        });
      },
    },
    {
      expected: {
        filters: { limit: null, minTokens: 1, project: null, since: '2026-07-08T10:01:00.000Z', sort: 'date' },
        generatedAt: instant(0),
        sessions: 3,
        unpriced: 1,
      },
      id: 'cli.reports/payload',
      project: (observation) => {
        const payload = valueAt(stepsOf(observation, 'stored').payload ?? null, ['stdout']) ?? null;
        return {
          filters: valueAt(payload, ['filters']) ?? null,
          generatedAt: valueAt(payload, ['generatedAt']) ?? null,
          sessions: valueAt(payload, ['analytics', 'sessionCount']) ?? null,
          unpriced: valueAt(payload, ['analytics', 'unpricedCount']) ?? null,
        };
      },
    },
    {
      // The one who asks is told what was not found, apart from the report. The engine that serves says the same.
      expected: FRESH.map(() => ({ sessions: ALL, warnings: EMPTY_SOURCES })),
      id: 'cli.reports/fresh',
      project: (observation) => FRESH.map((action) => freshOf(observation, action)),
    },
    {
      expected: { effects: [NO_EFFECTS, NO_EFFECTS], sayings: [] },
      id: 'cli.reports/stored-read-effects',
      project: (observation) => ({
        effects: effectsOfActions(observation, ['stored', 'selected']),
        sayings: ['stored', 'selected'].flatMap((action) =>
          Object.values(stepsOf(observation, action))
            .map((result) => textOf(result, 'stderr'))
            .filter((text) => text !== ''),
        ),
      }),
    },
  ],
  collects: ['collection.source/claude.sessions', 'collection.source/codex.sessions'],
  fixture: {
    files: {
      ...machineFiles,
      ...claudeTranscript(TODAY),
      ...claudeTranscript(YESTERDAY),
      ...claudeTranscript(OLD),
      ...codexThread(THREAD),
    },
    id: 'cli.reports',
    tools: {},
    version: 1,
  },
  id: 'cli.reports',
  perform: async ({ play }) => {
    await play('fresh', cli('--json'), instant(0));
    await play('stored', atOnce(VIEWS), instant(1));
    const selections = Object.entries(SELECTIONS).map(([name, { options }]) => [name, stored('--json', ...options)]);
    await play('selected', atOnce(Object.fromEntries(selections)), instant(1));
    await play(
      'beside-engine',
      { besideEngine: true, kind: 'steps', steps: { fresh: cli('--json'), stored: stored('--json') } },
      instant(2),
    );
  },
};
