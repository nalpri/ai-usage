/**
 * The TypeScript application as a server in the transport of the Rust one: `POST /api/v1/<namespace>/<procedure>` with
 * plain JSON both ways, and a refusal as `{ error: { code, data, message } }`. Its own handler answers.
 *
 * It says `Listening on http://127.0.0.1:<port>/` once it does, on a port that was free. The store and the homes are the
 * ones the environment names.
 */
import path from 'node:path';

import { inOrpc } from '../golden/orpc.js';
import { throwUnlessInNewYork } from '../golden/zone.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [{ handleWebRpcRequest }, observability, registry, runtime, sinks] = await Promise.all([
  load('apps/web/src/lib/server/rpc/handler.server.ts'),
  load('apps/web/src/server/web-read-observability.server.ts'),
  load('apps/web/src/lib/server/observability/web-read-runtime-registry.server.ts'),
  load('packages/effect-runtime/src/index.ts'),
  load('packages/effect-runtime/src/node/index.ts'),
]);
// The application starts this with its server. Without it `session.page` answers QueryFailed.
registry.webReadObservabilityRuntimeRegistry.install(
  await observability.createWebReadObservabilityRuntime(
    sinks.makeSilentWideEventSinkLayer(
      runtime.makeAiUsageWideEventResource({
        instanceId: 'comparison',
        nodeEnvironment: 'test',
        surface: 'web',
        testRuntime: true,
      }),
    ),
  ),
);
// The causes of thousands of expected refusals would hide the one of a failure to start.
console.error = () => undefined;

throwUnlessInNewYork();

const TRANSPORT = '/api/v1';

const server = Bun.serve({
  fetch: async (request) => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(`${TRANSPORT}/`)) {
      return new Response('', { status: 404 });
    }
    const response = await handleWebRpcRequest(
      inOrpc(url.origin, url.pathname.slice(TRANSPORT.length), await request.text()),
    );
    const { json } = await response.json();
    const answer = response.ok ? json : { error: { code: json.code, data: json.data ?? null, message: json.message } };
    return Response.json(answer, { status: response.status });
  },
  hostname: '127.0.0.1',
  port: 0,
});
console.log(`Listening on http://127.0.0.1:${server.port}/`);
