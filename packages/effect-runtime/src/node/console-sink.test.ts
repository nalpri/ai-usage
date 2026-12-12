import { describe, expect, test } from 'bun:test';
import { Effect } from 'effect';
import { MAX_ANNOTATION_KEYS, MAX_COMPLETED_HOPS, type WideEventSnapshot } from '../model';
import { combineWideEventSinks, makeCaptureWideEventSink } from '../sink';
import {
  makeConsoleWideEventSink,
  renderPrettyWideEvent,
  selectConsoleLogFormat,
  selectConsoleLogLevel,
  stripWideEventAnsi,
} from './console-sink';
import { LogEnvironmentError } from './log-environment';
import { DISTINCT_REFUSED_VALUES, differencesBetweenRefusals } from './log-refusal.test-helper';

const SENTINEL = 'sentinel-7f3a';

const refusal = (read: () => unknown): LogEnvironmentError => {
  try {
    read();
  } catch (error) {
    if (error instanceof LogEnvironmentError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected a LogEnvironmentError');
};

const refusalText = (error: LogEnvironmentError): string =>
  JSON.stringify({ issues: error.issues, message: error.message, variable: error.variable });

const sampleEvent = (id: string): WideEventSnapshot => ({
  schemaVersion: 2,
  event: 'wide-event',
  eventId: id,
  boundary: 'test.boundary',
  startedAt: '2026-07-21T00:00:00.000Z',
  emittedAt: '2026-07-21T00:00:01.000Z',
  traceId: 'trace',
  spanId: 'span',
  outcome: 'success',
  durationMs: 1,
  error: null,
  resource: {
    instanceId: 'fixture-instance',
    runtimeMode: 'test',
    serviceName: 'ai-usage',
    serviceVersion: '0.1.0-test',
    surface: 'web',
  },
  annotations: { sourceId: 'cursor' },
  services: [],
});

const sourceRunFixture: WideEventSnapshot = {
  ...sampleEvent('source-success'),
  boundary: 'source.run',
  annotations: { changed: true, sourceId: 'cursor', warningsCount: 0 },
};

const publicationFixture: WideEventSnapshot = {
  ...sampleEvent('publication-success'),
  boundary: 'publication',
  annotations: { changed: true, revision: 'fixture-revision' },
};

const sessionsReadFixture: WideEventSnapshot = {
  ...sampleEvent('sessions-success'),
  boundary: 'web.sessions.read',
  annotations: { fingerprint: 'fixture-fingerprint', revision: 'fixture-revision' },
};

const degradedFixture: WideEventSnapshot = {
  ...sourceRunFixture,
  annotations: { changed: true, sourceId: 'cursor', warningsCount: 1 },
  eventId: 'source-degraded',
  outcome: 'degraded',
};

const failedFixture: WideEventSnapshot = {
  ...sessionsReadFixture,
  error: { code: 'query-failed', message: 'Fixture query failed', tag: 'QueryFailed' },
  eventId: 'sessions-failed',
  outcome: 'failure',
};

describe('console wide-event sink', () => {
  test('renders a semantic pretty view and one physical JSON line', () => {
    const lines: string[] = [];
    const pretty = makeConsoleWideEventSink({
      format: 'pretty',
      write: (line) => lines.push(line),
    });
    Effect.runSync(
      pretty.submit({
        ...sampleEvent('pretty'),
        services: [
          {
            name: 'child',
            traceId: 't',
            spanId: 's',
            outcome: 'success',
            durationMs: 2,
          },
        ],
      }),
    );
    expect(stripWideEventAnsi(lines[0] ?? '')).toBe('00:00:01.000Z  ✓  test.boundary  1.0ms  event=pretty');

    const jsonLines: string[] = [];
    const json = makeConsoleWideEventSink({
      format: 'json',
      write: (line) => jsonLines.push(line),
    });
    Effect.runSync(json.submit(sampleEvent('json')));
    expect(jsonLines).toHaveLength(1);
    expect(jsonLines[0]?.includes('\n')).toBe(false);
    expect(JSON.parse(jsonLines[0]!).eventId).toBe('json');
  });

  test('keeps identity fields in pretty output', () => {
    const text = renderPrettyWideEvent(sampleEvent('pretty-id'));
    expect(text).toContain('test.boundary');
    expect(text).toContain('event=pretty-i');
  });

  test('expands public failure context as bounded multiline detail', () => {
    const text = renderPrettyWideEvent({
      ...sampleEvent('12345678-1234-1234-1234-123456789abc'),
      error: { code: 'paused', message: 'Collection is paused', tag: 'CliArgumentError' },
      outcome: 'failure',
    });

    expect(text).toContain('error CliArgumentError/paused: "Collection is paused"');
    expect(text).toContain('event=12345678');
    expect(text.includes('\n')).toBe(true);
  });

  test('renders a projected failure cause with its operation and without a message', () => {
    const text = stripWideEventAnsi(
      renderPrettyWideEvent({
        ...sourceRunFixture,
        error: { code: 'ENOENT', operation: 'readLines', tag: 'LocalHistoryError' },
        outcome: 'failure',
      }),
    );
    expect(text).toContain('error LocalHistoryError/ENOENT@readLines');
    expect(text).not.toContain('@readLines:');

    const tagOnly = stripWideEventAnsi(
      renderPrettyWideEvent({
        ...sourceRunFixture,
        error: { operation: 'readLines', tag: 'Error' },
        outcome: 'failure',
      }),
    );
    expect(tagOnly).toContain('error Error@readLines');
  });

  test('routes outcomes by severity and filters only the console transport', () => {
    const writes: Array<{ line: string; severity: string }> = [];
    const sink = makeConsoleWideEventSink({
      format: 'pretty',
      level: 'warn',
      write: (line, severity) => writes.push({ line, severity }),
    });

    Effect.runSync(sink.submit(sourceRunFixture));
    Effect.runSync(sink.submit(degradedFixture));
    Effect.runSync(sink.submit(failedFixture));

    expect(writes.map(({ severity }) => severity)).toEqual(['warn', 'error']);
    expect(writes.map(({ line }) => stripWideEventAnsi(line).split('\n')[0])).toEqual([
      '00:00:01.000Z  !  source.run  1.0ms  event=source-d',
      '00:00:01.000Z  ✗  web.sessions.read  1.0ms  event=sessions',
    ]);
  });

  test('debug includes complete hops, annotations, and resource context', () => {
    const text = renderPrettyWideEvent(
      {
        ...sourceRunFixture,
        services: [
          {
            annotations: { phase: 'outer' },
            children: [
              {
                durationMs: 1,
                name: 'inner',
                outcome: 'success',
                spanId: 'inner-span',
                traceId: 'trace',
              },
            ],
            durationMs: 2,
            name: 'outer',
            outcome: 'success',
            spanId: 'outer-span',
            traceId: 'trace',
          },
        ],
      },
      { detail: 'debug' },
    );

    const stripped = stripWideEventAnsi(text);
    expect(stripped).toContain('└─ ✓ outer 2.0ms  phase=outer');
    expect(stripped).toContain('   └─ ✓ inner 1.0ms');
    expect(stripped).toContain('annotations changed=true sourceId=cursor warningsCount=0');
    expect(stripped).toContain('resource web/test ai-usage@0.1.0-test instance=fixture-instance');
  });

  test('debug renders the complete canonically bounded hop tree and root annotations', () => {
    const services = Array.from({ length: MAX_COMPLETED_HOPS }, (_, index) => ({
      durationMs: 1,
      name: `hop-${index}`,
      outcome: 'success' as const,
      spanId: `span-${index}`,
      traceId: 'trace',
    }));
    const annotations = Object.fromEntries(
      Array.from({ length: MAX_ANNOTATION_KEYS }, (_, index) => [`field-${index}`, index]),
    );

    const text = stripWideEventAnsi(
      renderPrettyWideEvent({ ...sampleEvent('complete-debug'), annotations, services }, { detail: 'debug' }),
    );

    expect(text).not.toContain('additional hops omitted');
    expect(text).toContain(`└─ ✓ hop-${MAX_COMPLETED_HOPS - 1} 1.0ms`);
    for (let index = 0; index < MAX_ANNOTATION_KEYS; index++) {
      expect(text).toContain(`field-${index}=${index}`);
    }
  });

  test('shows a nested failing hop in anomaly output at info detail', () => {
    const text = stripWideEventAnsi(
      renderPrettyWideEvent({
        ...sampleEvent('nested-failure'),
        annotations: { failureKind: 'query-failed' },
        outcome: 'failure',
        services: [
          {
            children: [
              {
                durationMs: 1,
                name: 'revision.parse',
                outcome: 'failure',
                spanId: 'parse-span',
                traceId: 'trace',
              },
            ],
            durationMs: 2,
            name: 'revision.execute',
            outcome: 'success',
            spanId: 'execute-span',
            traceId: 'trace',
          },
        ],
      }),
    );

    expect(text).toContain('└─ ✗ revision.parse 1.0ms');
    expect(text).toContain('annotations failureKind=query-failed');
  });

  test('reads each LOG_LEVEL of its vocabulary, and info when unset', () => {
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      expect(selectConsoleLogLevel({ LOG_LEVEL: level })).toBe(level);
    }
    expect(selectConsoleLogLevel({})).toBe('info');
  });

  test('refuses a LOG_LEVEL outside its vocabulary with a typed error naming the variable, never the value', () => {
    const texts = ['verbose', 'INFO', ' debug', '', SENTINEL].map((value) => {
      const error = refusal(() => selectConsoleLogLevel({ LOG_LEVEL: value }));
      expect(error.variable).toBe('LOG_LEVEL');
      expect(error.message).toBe('LOG_LEVEL must be unset or one of debug, info, warn, error.');
      expect(error.issues.length).toBeGreaterThan(0);
      return refusalText(error);
    });
    // The refusal is the same whatever the value, so it cannot carry it.
    expect(new Set(texts).size).toBe(1);
    expect(texts[0]).not.toContain('sentinel');
    expect(texts[0]).not.toContain('verbose');
    const [first, second] = DISTINCT_REFUSED_VALUES.map((value) =>
      refusal(() => selectConsoleLogLevel({ LOG_LEVEL: value })),
    );
    expect(differencesBetweenRefusals(first, second)).toEqual([]);
  });

  test('reads LOG_FORMAT json and pretty as given, and the terminal default when unset', () => {
    expect(selectConsoleLogFormat({ LOG_FORMAT: 'json' }, { isTTY: true })).toBe('json');
    expect(selectConsoleLogFormat({ LOG_FORMAT: 'pretty' }, { isTTY: false })).toBe('pretty');
    expect(selectConsoleLogFormat({}, { isTTY: true })).toBe('pretty');
    expect(selectConsoleLogFormat({}, { isTTY: false })).toBe('json');
  });

  test('refuses a LOG_FORMAT outside its vocabulary with a typed error naming the variable, never the value', () => {
    const texts = ['JSON', 'text', ' json', '', SENTINEL].map((value) => {
      const error = refusal(() => selectConsoleLogFormat({ LOG_FORMAT: value }, { isTTY: true }));
      expect(error.variable).toBe('LOG_FORMAT');
      expect(error.message).toBe('LOG_FORMAT must be unset or one of json, pretty.');
      expect(error.issues.length).toBeGreaterThan(0);
      return refusalText(error);
    });
    expect(new Set(texts).size).toBe(1);
    expect(texts[0]).not.toContain('sentinel');
    expect(texts[0]).not.toContain('JSON');
    const [first, second] = DISTINCT_REFUSED_VALUES.map((value) =>
      refusal(() => selectConsoleLogFormat({ LOG_FORMAT: value }, { isTTY: true })),
    );
    expect(differencesBetweenRefusals(first, second)).toEqual([]);
  });

  test('reports logical submissions separately from transport delivery', () => {
    const file = makeCaptureWideEventSink();
    const consoleSink = makeCaptureWideEventSink();
    const combined = combineWideEventSinks({ name: 'file', sink: file }, { name: 'console', sink: consoleSink });

    Effect.runSync(combined.submit(sourceRunFixture));
    expect(Effect.runSync(combined.diagnostics())).toEqual({
      accepted: 1,
      dropped: 0,
      failed: 0,
      submitted: 1,
      transports: {
        console: { accepted: 1, dropped: 0, failed: 0 },
        file: { accepted: 1, dropped: 0, failed: 0 },
      },
    });
  });

  test('fixtures represent audited boundary and anomaly shapes without local data', () => {
    expect([
      sourceRunFixture.boundary,
      publicationFixture.boundary,
      sessionsReadFixture.boundary,
      degradedFixture.outcome,
      failedFixture.outcome,
    ]).toEqual(['source.run', 'publication', 'web.sessions.read', 'degraded', 'failure']);
  });
});
