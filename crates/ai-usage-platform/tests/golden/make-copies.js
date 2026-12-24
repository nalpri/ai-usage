// Writes event-copies.json: events, and what the TypeScript programs show of each of them on a terminal.
//
//   bun crates/ai-usage-platform/tests/golden/make-copies.js
//
// The tests of src/event_log/copy.rs make the same events.

import path from 'node:path';
import { renderPrettyWideEvent } from '../../../../packages/effect-runtime/src/node/console-sink';

const span = '0123456789abcdef';
const traceId = `${span}${span}`;
const step = (name, outcome, durationMs, more = {}) => ({
  name,
  traceId,
  spanId: span,
  outcome,
  durationMs,
  ...more,
});
const event = (boundary, outcome, durationMs, more = {}) => ({
  schemaVersion: 2,
  event: 'wide-event',
  boundary,
  emittedAt: '2026-12-24T04:14:40.179Z',
  eventId: '7ed8d83d-708d-4000-8000-000000000001',
  spanId: span,
  startedAt: '2026-12-24T04:14:39.000Z',
  traceId,
  outcome,
  durationMs,
  error: null,
  resource: {
    instanceId: '10000000-0000-4000-8000-000000000001',
    runtimeMode: 'development',
    serviceName: 'ai-usage',
    serviceVersion: '0.1.0',
    surface: 'engine',
  },
  annotations: {},
  services: [],
  ...more,
});

const names = 'zulu Yankee xray Whiskey victor Uniform tango Sierra romeo Quebec papa Oscar november'.split(' ');
const events = [
  event('migration', 'success', 12.5, { annotations: { phase: 'startup' } }),
  // The only step says nothing new, or it does.
  event('publication', 'success', 100, { services: [step('publication.publish', 'success', 90)] }),
  event('publication', 'success', 100, { services: [step('publication.publish', 'success', 89)] }),
  event('source.run', 'success', 8, {
    annotations: { sourceId: 'codex.usage-limits', changed: true, inputCount: 1, rowsBytesDelta: -5 },
    services: [
      step('source.execute', 'success', 7, {
        children: [step('quota.refresh', 'success', 6, { annotations: { claudeCodeVersion: '2.1.0' } })],
      }),
    ],
  }),
  event('source.run', 'degraded', 8, {
    annotations: { warningCodes: ['a', 'b'], warningsCount: 2 },
    services: [
      step('one', 'success', 1),
      step('two', 'success', 7, {
        children: [
          step('quota.refresh', 'success', 1),
          step('quota.refresh', 'degraded', 2, { children: [step('last', 'timed-out', 1)] }),
          step('quota.refresh', 'interrupted', 3),
        ],
      }),
      step('three', 'failure', 1),
    ],
  }),
  event('engine.command', 'failure', 3, {
    error: { tag: 'UsageStoreError', code: 'busy', operation: 'publishServedReportRevision' },
    annotations: Object.fromEntries([...names.map((name, index) => [name, index]), ['commandId', 'c'.repeat(128)]]),
  }),
  event('engine.command', 'interrupted', 3, { error: { tag: 'AbortError' } }),
  // More steps than are shown.
  event('source.run', 'failure', 3, {
    services: [step('all', 'failure', 1, { children: Array.from({ length: 40 }, () => step('each', 'failure', 1)) })],
  }),
];

const copies = events.map((each) => ({
  event: each,
  info: renderPrettyWideEvent(each, { detail: 'info' }),
  debug: renderPrettyWideEvent(each, { detail: 'debug' }),
}));
await Bun.write(path.join(import.meta.dirname, 'event-copies.json'), `${JSON.stringify(copies, null, 1)}\n`);
