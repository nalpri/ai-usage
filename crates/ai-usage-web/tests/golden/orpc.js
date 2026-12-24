import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const { rpcPolicyForPath } = await import(path.join(root, 'apps/web/src/lib/server/rpc/request-policy-handler.ts'));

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
