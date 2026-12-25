/**
 * Writes `merge-upload.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/merge-upload.js`.
 *
 * It holds what `/api/manual-merge/upload` answers a page that brings a file, the command that it sends the engine for it,
 * and what it makes of each answer of that one. The client of the engine is the one of the application, and what it hears
 * is played, as the inbox is: no file is left anywhere.
 */
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [
  { handleManualMergeUploadEndpoint },
  { createManualMergeUploadHandler },
  { handleManualMergeUpload },
  { executeUsageEngineCommandToCompletion },
  { createUsageEngineControlClient },
  { stableUsageEngineErrorMessages },
  { assertUsageEngineRendezvousTarget, parseUsageEngineRendezvous },
  { fixtureInstanceId, fixtureStatus },
] = await Promise.all([
  load('apps/web/src/lib/features/sync/server/manual-merge-endpoints.server.ts'),
  load('apps/web/src/lib/server/rpc/sync.ts'),
  load('apps/web/src/server/manual-merge-upload.server.ts'),
  load('apps/web/src/server/usage-engine-command.server.ts'),
  load('packages/usage-engine-control/src/client.ts'),
  load('packages/usage-engine-control/src/errors.ts'),
  load('packages/usage-engine-control/src/rendezvous.ts'),
  load('packages/usage-engine-control/src/test-fixtures.ts'),
]);

const ORIGIN = 'http://127.0.0.1:3000';
/** Stands for the origin of the server that is asked, in what a page sends it. */
const OWN = '<own>';
const HANDOFF = '00000000-0000-4000-8000-000000000001';
const LONGEST_URL = 16 * 1024;

const proof = { confirmationToken: `v1.${'a'.repeat(64)}`, documentDigest: 'b'.repeat(64) };
const preview = {
  bundle: { generatedAt: '2026-07-15T10:00:00.000Z', machineId: 'machine-b', machineLabel: 'Étude <b>' },
  bytes: 2,
  ...proof,
  kind: 'merge-preview',
  result: {
    deleted: 0,
    fleetChanged: false,
    inserted: 2,
    reactivated: 0,
    superseded: 0,
    unchanged: 1,
    updated: 0,
    warnings: 1,
  },
  rows: 3,
  warningCount: 1,
  warningItems: ['One row was skipped.'],
};

const JSON_FILE = { 'content-type': 'application/json', origin: OWN };
const previewing = { ...JSON_FILE, 'x-ai-usage-merge-action': 'preview' };
const confirming = {
  ...JSON_FILE,
  'x-ai-usage-merge-action': 'confirm',
  'x-ai-usage-merge-confirmation': proof.confirmationToken,
  'x-ai-usage-merge-digest': proof.documentDigest,
};
const ofCursor = { 'content-type': 'text/csv', origin: OWN, 'x-ai-usage-merge-action': 'cursor' };
const without = (headers, name) => Object.fromEntries(Object.entries(headers).filter(([key]) => key !== name));
const brings = (headers, more = {}) => ({ body: '{}', headers, method: 'POST', ...more });

/** What a page sends, and what the engine makes of it. One that is refused before has no engine. */
const REQUESTS = {
  'a file to look at': brings(previewing, { engine: { output: preview } }),
  'a file to take in': brings(confirming, { engine: { output: { kind: 'none' } } }),
  'an export of Cursor': brings(ofCursor, {
    body: 'Date,Model\n2026-07-15,é\n',
    engine: { output: { alreadyImported: false, artifactName: 'cursor-1.csv', kind: 'cursor-import' } },
  }),
  'a type with parameters': brings(
    { ...previewing, 'content-type': 'Application/JSON ; charset=utf-8' },
    { engine: { output: preview } },
  ),
  'a page that tells the site alone': brings(
    { ...without(previewing, 'origin'), 'sec-fetch-site': 'same-origin' },
    { engine: { output: preview } },
  ),
  'no text of the kind that it says': brings(previewing, { body: 'no JSON', engine: { code: 'merge-invalid-json' } }),
  ...Object.fromEntries(
    Object.keys(stableUsageEngineErrorMessages).flatMap((code) => [
      [`a preview that ends with ${code}`, brings(previewing, { engine: { code } })],
      [`an import of Cursor that ends with ${code}`, brings(ofCursor, { engine: { code } })],
    ]),
  ),
  'an engine that takes no command now': brings(previewing, { engine: { refusal: 'engine-busy' } }),
  'an engine that refuses the command': brings(confirming, { engine: { refusal: 'command-rejected' } }),
  'an engine that cannot read its store': brings(previewing, {
    engine: { status: { degradedReason: { code: 'store-missing' }, readiness: 'degraded' } },
  }),
  'an engine of another version of the store': brings(confirming, { engine: { status: { storeSchemaVersion: 6 } } }),
  ...Object.fromEntries(
    Object.entries({ isOfAnotherStore: 'of another store', isUnreadable: 'whose answer is none' }).flatMap(
      ([lack, words]) => [
        [`a preview by an engine ${words}`, brings(previewing, { engine: { [lack]: true } })],
        [`an import of Cursor by an engine ${words}`, brings(ofCursor, { engine: { [lack]: true } })],
      ],
    ),
  ),
  'another site': brings({ ...previewing, 'sec-fetch-site': 'cross-site' }),
  'another origin': brings({ ...previewing, origin: 'http://elsewhere.example' }),
  'an origin that is none': brings({ ...previewing, origin: 'nowhere' }),
  'another protocol': brings({ ...previewing, 'x-forwarded-proto': 'https' }),
  'no sign of a page': brings(without(previewing, 'origin')),
  'a page of another site': brings({ ...without(previewing, 'origin'), referer: 'http://127.0.0.1:3000.example/' }),
  'an address that is too long': brings(previewing, { query: `?${'a'.repeat(LONGEST_URL)}` }),
  'no action': brings(JSON_FILE),
  'an empty action': brings({ ...previewing, 'x-ai-usage-merge-action': '' }),
  'an action in capitals': brings({ ...previewing, 'x-ai-usage-merge-action': 'Preview' }),
  'no proof': brings(without(without(confirming, 'x-ai-usage-merge-confirmation'), 'x-ai-usage-merge-digest')),
  'no digest': brings(without(confirming, 'x-ai-usage-merge-digest')),
  'a proof of another version': brings({ ...confirming, 'x-ai-usage-merge-confirmation': `v2.${'a'.repeat(64)}` }),
  'a digest in capitals': brings({ ...confirming, 'x-ai-usage-merge-digest': 'B'.repeat(64) }),
  'a wrong action and a wrong type': brings({ ...JSON_FILE, 'content-type': 'text/csv' }),
  'a file of no type': brings(without(previewing, 'content-type')),
  'a table to look at': brings({ ...previewing, 'content-type': 'text/csv' }),
  'an export of Cursor as JSON': brings({ ...ofCursor, 'content-type': 'application/json' }),
  'a text': brings({ ...previewing, 'content-type': 'text/plain' }),
  'nothing to look at': brings(previewing, { body: '' }),
  'nothing to take in': brings(confirming, { body: '' }),
  'nothing of Cursor': brings(ofCursor, { body: '' }),
  'half a letter': brings(previewing, { body: { bytes: [0x22, 0xc3, 0x22] } }),
  'half a letter of Cursor': brings(ofCursor, { body: { bytes: [0xff] } }),
  'half a letter, and of the wrong type': brings(
    { ...previewing, 'content-type': 'text/csv' },
    { body: { bytes: [0xff] } },
  ),
};

const SEEN = { instanceId: fixtureInstanceId, protocolVersion: 5 };
const told = (event) => `id: ${event.eventId}\nevent: usage-engine\ndata: ${JSON.stringify(event)}\n\n`;

/** The client of the application for an engine that does as `engine` says. It keeps each command that it is sent. */
const clientOf = (engine, commands) => {
  const status = { ...fixtureStatus(), storeSchemaVersion: 5, ...engine.status };
  const events = new TransformStream();
  const writer = events.writable.getWriter();
  const tell = (event) => writer.write(new TextEncoder().encode(told(event))).catch(() => undefined);
  const answers = {
    '/v1/events': () => {
      tell({ event: 'status', eventId: 'status:0', instanceId: fixtureInstanceId, sequence: 0, status });
      return new Response(events.readable, { headers: { 'content-type': 'text/event-stream' } });
    },
    '/v1/status': () => Response.json(status),
    '/v1/commands': ({ command, commandId }) => {
      commands.push(command);
      if (engine.isUnreadable) {
        return Response.json({});
      }
      if (engine.refusal !== undefined) {
        const error = { code: engine.refusal, message: 'in /home/somebody' };
        return Response.json({ ...SEEN, commandId, error, ok: false });
      }
      const end =
        engine.code === undefined
          ? { output: engine.output, state: 'succeeded' }
          : { error: { code: engine.code, message: 'in /home/somebody' }, state: 'failed' };
      tell({
        completion: { command: command.command, commandId, completedAt: status.generatedAt, ...end },
        event: 'command-completed',
        eventId: 'completion:1',
        instanceId: fixtureInstanceId,
        sequence: 1,
      });
      return Response.json({ ...SEEN, admission: 'accepted', commandId, ok: true });
    },
  };
  return createUsageEngineControlClient({
    // Whoever takes a command back hears nothing.
    fetch: async (url, init) =>
      answers[new URL(url).pathname]?.(init.body === undefined ? undefined : JSON.parse(init.body)) ??
      new Response(null, { status: 404 }),
    resolveRendezvous: () => {
      const rendezvous = parseUsageEngineRendezvous({
        ...SEEN,
        port: 41_321,
        targetId: 'a'.repeat(64),
        token: 'fixture-token-with-at-least-thirty-two-bytes',
      });
      const target = (engine.isOfAnotherStore ? 'b' : 'a').repeat(64);
      return Promise.resolve(rendezvous).then((found) => {
        assertUsageEngineRendezvousTarget(found, target);
        return found;
      });
    },
  });
};

const answerOf = async ({ body, engine, headers, method, query = '' }) => {
  const commands = [];
  const played = {
    executeCommand: (command) => executeUsageEngineCommandToCompletion(clientOf(engine, commands), command),
    stageHandoff: () =>
      Promise.resolve({
        cleanup: () => Promise.resolve(),
        input: { handoffId: HANDOFF, kind: 'inbox-handoff' },
      }),
  };
  const own = Object.entries(headers).map(([name, value]) => [name, value.replace(OWN, ORIGIN)]);
  const request = new Request(`${ORIGIN}/api/manual-merge/upload${query}`, {
    body: body?.bytes === undefined ? body : new Uint8Array(body.bytes),
    headers: [...own, ['host', '127.0.0.1:3000']],
    method,
  });
  // A body that is a text brings its own type, which no page would send.
  if (!own.some(([name]) => name === 'content-type')) {
    request.headers.delete('content-type');
  }
  const response = await handleManualMergeUploadEndpoint(request, 'live', {
    loadUpload: () =>
      Promise.resolve(createManualMergeUploadHandler((asked) => handleManualMergeUpload(asked, played))),
  });
  return { answer: await response.json(), command: commands[0] ?? null, status: response.status };
};

const lines = [];
for (const [name, request] of Object.entries(REQUESTS)) {
  lines.push(JSON.stringify({ name, ...request, ...(await answerOf(request)) }));
}
await Bun.write(path.join(import.meta.dir, 'merge-upload.json'), `[\n${lines.join(',\n')}\n]\n`);
console.log(`${lines.length} requests`);
