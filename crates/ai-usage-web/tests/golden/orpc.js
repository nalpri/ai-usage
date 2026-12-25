import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const { rpcPolicyForPath } = await load('apps/web/src/lib/server/rpc/request-policy-handler.ts');
const { createWebReadObservabilityRuntime } = await load('apps/web/src/server/web-read-observability.server.ts');
const { webReadObservabilityRuntimeRegistry } = await load(
  'apps/web/src/lib/server/observability/web-read-runtime-registry.server.ts',
);
const { makeAiUsageWideEventResource, makeWideEventResourceLayer, makeWideEventSinkLayer } = await load(
  'packages/effect-runtime/src/index.ts',
);
const [{ sync, void: nothing }, { merge }] = await Promise.all([
  load('node_modules/effect/dist/Effect.js'),
  load('node_modules/effect/dist/Layer.js'),
]);

/** What the application told its log of events since it was started. */
const events = [];
const resource = makeAiUsageWideEventResource({ instanceId: 'golden', nodeEnvironment: 'test', surface: 'web' });
const sink = { diagnostics: () => nothing, submit: (event) => sync(() => events.push(event)) };
webReadObservabilityRuntimeRegistry.install(
  await createWebReadObservabilityRuntime(merge(makeWideEventSinkLayer(sink), makeWideEventResourceLayer(resource))),
);

const withoutTime = ({ sqliteReadMs, ...notes }) =>
  sqliteReadMs === undefined ? notes : { ...notes, sqliteReadMs: typeof sqliteReadMs };
const stepOf = ({ annotations = {}, children = [], name, outcome }) => [
  name,
  outcome,
  withoutTime(annotations),
  children.map(stepOf),
];
/** An event without its moments and its identities, and without what each one says of a request over HTTP. */
export const shortened = ({ annotations, boundary, error, outcome, services }) => {
  const { caller, procedure, transport, ...notes } = annotations;
  const usual = boundary === 'web.rpc' ? 'query' : undefined;
  const unusual = transport === usual ? {} : { transport: transport ?? null };
  return [boundary, outcome, error, { ...notes, ...unusual }, services.map(stepOf)];
};
const USUAL = JSON.stringify([['web.rpc', 'success', null, {}, []]]);

/** The events of the application since the last call. */
export const toldEvents = () => events.splice(0);

/**
 * `ask` gives what the application answered. This gives the events of it as well, unless there is only the usual one: a
 * request that succeeded.
 */
export const telling =
  (ask) =>
  async (...asked) => {
    const first = events.length;
    const answered = await ask(...asked);
    const told = events.slice(first).map(shortened);
    return JSON.stringify(told) === USUAL ? answered : { ...answered, events: told };
  };

/**
 * A question to the TypeScript application in the transport of oRPC, where the reads of the current report are links.
 * `procedure` is `/<namespace>/<procedure>`, and `body` the JSON that the Rust server is sent.
 */
export const inOrpc = (origin, procedure, body) => {
  // An empty body is one without a value.
  const enveloped = body === '' ? '{}' : `{"json":${body}}`;
  const headers = { host: new URL(origin).host };
  if (rpcPolicyForPath(procedure)?.method === 'GET') {
    return new Request(`${origin}/rpc${procedure}?data=${encodeURIComponent(enveloped)}`, { headers });
  }
  return new Request(`${origin}/rpc${procedure}`, {
    body: enveloped,
    headers: { ...headers, 'content-type': 'application/json' },
    method: 'POST',
  });
};

/** What the TypeScript application answered, as the Rust server sends it: without the envelope of oRPC. */
export const withoutOrpc = async (response) => {
  const body = await response.json();
  // What refuses an answer that is too large knows nothing of oRPC.
  if (body.json === undefined && body.ok === false) {
    return { error: { code: body.error.tag, message: body.error.message, data: null } };
  }
  const { json } = body;
  return response.ok ? json : { error: { code: json.code, message: json.message, data: json.data ?? null } };
};
