/**
 * The page server of the stand-in: the one of the reference behind the transport of a candidate. It is written from the
 * description of that transport and shares nothing with the translation of the harness, which it is there to prove.
 */
import path from 'node:path';
import { envelopeOf } from './question';

const APPLICATION = path.join(import.meta.dir, '..', 'application');
const API = '/api/v1';
const DESCRIPTION = '/api/v1/openapi.json';
/** Where the reference answers its procedures. A candidate has nothing there, and neither has the stand-in. */
const RPC = '/rpc';
const { rpcGetPaths } = (await import(
  path.join(APPLICATION, 'packages/web-contract/src/rpc-get-paths.generated.ts')
)) as { readonly rpcGetPaths: readonly string[] };

type Answer = (request: Request) => Promise<Response>;

interface Sent {
  readonly error?: { readonly message: string; readonly tag: string };
  readonly json?: { readonly code?: string; readonly data?: unknown; readonly message?: string };
}

const refusal = (code: string | undefined, message: string | undefined, data: unknown = null): string =>
  JSON.stringify({ error: { code, data, message } });

/** Asks the reference what one operation is asked: the same person, the same page, another spelling. */
const questionFor = async (request: Request, url: URL): Promise<Request> => {
  const name = url.pathname.slice(API.length);
  const isRead = rpcGetPaths.includes(name.slice(1));
  const headers = new Headers(request.headers);
  const target = new URL(`/rpc${name}${url.search}`, url);
  const text = await request.text();
  const isAsked = isRead && request.method === 'POST';
  if (isAsked) {
    target.searchParams.set('data', envelopeOf(text));
  }
  if (isRead && (isAsked || request.method === 'GET')) {
    headers.delete('content-length');
    return new Request(target, { headers, method: isAsked ? 'GET' : 'POST' });
  }
  if (text === '') {
    return new Request(target, { headers, method: request.method });
  }
  const body = envelopeOf(text);
  headers.set('content-length', String(Buffer.byteLength(body)));
  return new Request(target, { body, headers, method: request.method });
};

/** The text of an answer, which the reference compresses for a client that accepts it. */
const textOf = async (response: Response, headers: Headers): Promise<string> => {
  const encoding = headers.get('content-encoding');
  if (encoding === null || response.body === null) {
    return await response.text();
  }
  headers.delete('content-encoding');
  return await new Response(response.body.pipeThrough(new DecompressionStream(encoding as CompressionFormat))).text();
};

const answerOf = async (response: Response, isRead: boolean): Promise<Response> => {
  const { status } = response;
  const headers = new Headers(response.headers);
  const sent = JSON.parse(await textOf(response, headers)) as Sent;
  if (status === 200) {
    return new Response(JSON.stringify(sent.json), { headers, status });
  }
  if (isRead && status === 405) {
    headers.set('allow', 'POST');
    return new Response(refusal(sent.error?.tag, 'This operation requires POST.'), { headers, status });
  }
  const { code = sent.error?.tag, data, message = sent.error?.message } = sent.json ?? {};
  return new Response(refusal(code, message, data), { headers, status });
};

const isBelow = (prefix: string, { pathname }: URL): boolean =>
  pathname === prefix || pathname.startsWith(`${prefix}/`);

const behindApi =
  (answer: Answer): Answer =>
  async (request) => {
    const url = new URL(request.url);
    if (isBelow(RPC, url)) {
      return new Response('Nothing is here.', { status: 404 });
    }
    if (!isBelow(API, url) || url.pathname === DESCRIPTION) {
      return await answer(request);
    }
    const isRead = rpcGetPaths.includes(url.pathname.slice(API.length + 1));
    const response = await answer(await questionFor(request, url));
    return await answerOf(response, isRead);
  };

const { serve } = Bun;
Object.assign(Bun, {
  serve: (options: { readonly fetch: (this: unknown, request: Request, server: unknown) => Promise<Response> }) =>
    serve({
      ...options,
      fetch(request: Request, server: unknown) {
        return behindApi((asked) => options.fetch.call(server, asked, server))(request);
      },
    } as Parameters<typeof serve>[0]),
});
await import(path.join(APPLICATION, 'apps/web/start.mjs'));
