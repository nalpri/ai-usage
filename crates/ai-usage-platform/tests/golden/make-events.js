// Writes what the TypeScript programs make of the events of their log:
//
// - event-copies.json: what they show of each event on a terminal. The tests of src/event_log/copy.rs make the same events.
// - web-event-copies.json: the same for the web server, which has a form of its own.
// - event-texts.json: what becomes of a text in an event.
//
//   bun crates/ai-usage-platform/tests/golden/make-events.js

import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../../..');
const runtime = path.join(root, 'packages/effect-runtime/src');
const { renderPrettyWideEvent } = await import(path.join(runtime, 'node/console-sink.ts'));
const { projectWebWideEvent } = await import(path.join(root, 'apps/web/src/server/wide-event-presentation.server.ts'));
const { sanitizeWideEventAnnotations } = await import(path.join(runtime, 'sanitize.ts'));

const write = async (name, value) =>
  await Bun.write(path.join(import.meta.dirname, name), `${JSON.stringify(value, null, 1)}\n`);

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
  // The middle between two digits, and what only looks like it.
  ...[
    [1.6, 1.44],
    [1.25, 0.75],
    [1.35, 1.15],
    [4.25, 0.25],
    [1024.25, 1.05],
  ].map(([all, part]) =>
    event('publication', 'success', all, { services: [step('publication.publish', 'success', part)] }),
  ),
  event('source.run', 'success', 8, {
    annotations: { sourceId: 'codex.usage-limits', changed: true, inputCount: 1, rowsBytesDelta: -5 },
    services: [
      step('source.execute', 'success', 7, {
        children: [step('quota.refresh', 'success', 6, { annotations: { claudeCodeVersion: '2.1.0' } })],
      }),
    ],
  }),
  event('source.run', 'degraded', 8, {
    annotations: { warningCodes: ['a', 'b b'], warningsCount: 2, claudeCodeVersion: '2.1.0 (a "client")' },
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
    annotations: Object.fromEntries([
      ...names.map((name, index) => [name, index]),
      ['commandId', `${'c'.repeat(118)}😀c`],
    ]),
  }),
  event('engine.command', 'interrupted', 3, { error: { tag: 'AbortError' } }),
  // More steps than are shown.
  event('source.run', 'failure', 3, {
    services: [step('all', 'failure', 1, { children: Array.from({ length: 40 }, () => step('each', 'failure', 1)) })],
  }),
];

// Half a character is written as the sign for a character that is not one.
const copied = (each, options) => ({
  event: each,
  info: renderPrettyWideEvent(each, { ...options, detail: 'info' }).toWellFormed(),
  debug: renderPrettyWideEvent(each, { ...options, detail: 'debug' }).toWellFormed(),
});
await write(
  'event-copies.json',
  events.map((each) => copied(each, {})),
);

const asked = { caller: 'http', procedure: '/session/page', transport: 'query' };
const list = { fingerprint: 'f1', revision: 'r1' };
const read = [step('revision.execute', 'success', 2), step('revision.parse', 'success', 1)];
const webEvents = [
  event('web.sessions.read', 'success', 4, {
    annotations: { ...list, sqliteReadMs: 1.5, hasCursor: false, hasMore: true, itemCount: 50, sessionCount: 120 },
    services: read,
  }),
  event('web.sessions.read', 'success', 4, {
    annotations: { ...list, sqliteReadMs: 2, hasMore: false, itemCount: 0 },
    services: read,
  }),
  event('web.sessions.read', 'failure', 4, {
    annotations: { ...list, failureKind: 'revision-expired' },
    services: read.slice(0, 1),
  }),
  event('web.rpc', 'success', 5, { annotations: asked }),
  event('web.rpc', 'degraded', 5, {
    annotations: { ...asked, status: 503, rpcErrorCode: 'Unavailable', rpcErrorReason: 'busy' },
    error: { tag: 'UsageStoreError', code: 'busy', operation: 'openUsageStoreReader' },
  }),
  event('web.rpc', 'interrupted', 5, { annotations: asked }),
].map((each) => ({ ...each, resource: { ...each.resource, surface: 'web' } }));
await write(
  'web-event-copies.json',
  webEvents.map((each) => copied(each, { projector: projectWebWideEvent })),
);

const texts = [
  '',
  '2.1.0 (Claude Code)',
  '/a/place é\n"',
  '2.1.0?token=EXAMPLE',
  'Authorization: bearer abc.def, next; Basic dXNlcjpw',
  'BEARER\u00a0one\ufefftwo Bearer\u0085three Bearer \t\u2003four',
  'bearerx five, xbasic six, éBasic seven, Basic Bearer eight, Bearer ,nine',
  'https://a.test/?access_token=a&api_key=b#c&x=1&APIKEY=d e&password=é/f&secret=&token=g',
  '?\u017fecret=one ?to\u212aen=two ?secret=a?token=b ?token=[REDACTED]',
  `${'a'.repeat(4095)}é`,
  'a'.repeat(4096),
  `${'a'.repeat(4080)} Bearer ${'b'.repeat(100)}`,
  `${'a'.repeat(4000)}?token=${'b'.repeat(100)}`,
];
await write(
  'event-texts.json',
  texts.map((text) => {
    const { text: expected, observabilityTruncated: isCut = false } = sanitizeWideEventAnnotations({ text });
    return { text, expected, isCut };
  }),
);
