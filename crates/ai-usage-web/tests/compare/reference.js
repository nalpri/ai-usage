/**
 * The TypeScript application as a server in the transport of the Rust one: `POST /api/v1/<namespace>/<procedure>` with
 * plain JSON both ways, and a refusal as `{ error: { code, data, message } }`. Its own handler answers.
 *
 * `/events` gives what it told its log since the last time.
 *
 * It says `Listening on http://127.0.0.1:<port>/` once it does, on a port that was free. The store and the homes are the
 * ones the environment names.
 */
import path from 'node:path';

// It starts the log of events too, without which `session.page` answers QueryFailed.
import { inOrpc, toldEvents, withoutOrpc } from '../golden/orpc.js';
import { throwUnlessInNewYork } from '../golden/zone.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const { handleWebRpcRequest } = await load('apps/web/src/lib/server/rpc/handler.server.ts');
// The causes of thousands of expected refusals would hide the one of a failure to start.
console.error = () => undefined;

throwUnlessInNewYork();

const TRANSPORT = '/api/v1';

const server = Bun.serve({
  fetch: async (request) => {
    const url = new URL(request.url);
    if (url.pathname === '/events') {
      return Response.json(toldEvents());
    }
    if (!url.pathname.startsWith(`${TRANSPORT}/`)) {
      return new Response('', { status: 404 });
    }
    const response = await handleWebRpcRequest(
      inOrpc(url.origin, url.pathname.slice(TRANSPORT.length), await request.text()),
    );
    return Response.json(await withoutOrpc(response), { status: response.status });
  },
  hostname: '127.0.0.1',
  port: 0,
});
console.log(`Listening on http://127.0.0.1:${server.port}/`);
