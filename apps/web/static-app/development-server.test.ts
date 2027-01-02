import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer, resolveConfig } from 'vite';
import { developmentServer } from '../vite.static.config.ts';

const ADDRESS = 'AI_USAGE_DEVELOPMENT_API';

afterEach(() => {
  delete process.env[ADDRESS];
});

test('the development server hands the questions of a page to the web server as the browser asked them', async () => {
  let hasLeft = false;
  using api = Bun.serve({
    fetch: async (request) => {
      if (request.method === 'POST') {
        const { host, origin, 'sec-fetch-site': site } = Object.fromEntries(request.headers);
        return Response.json({ body: await request.json(), host, origin, path: new URL(request.url).pathname, site });
      }
      // Like the stream of the sources, which says something and then stays open.
      const events = new ReadableStream({
        cancel: () => {
          hasLeft = true;
        },
        start: (stream) => stream.enqueue('event: snapshot\n\n'),
      });
      return new Response(events, { headers: { 'content-type': 'text/event-stream' } });
    },
    hostname: '127.0.0.1',
    port: 0,
  });
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-development-server-'));
  const server = await createServer({
    configFile: false,
    logLevel: 'silent',
    root,
    server: { ...developmentServer(String(api.url)), host: '127.0.0.1', port: 0 },
  });
  try {
    await server.listen();
    const address = server.httpServer?.address();
    const origin = `http://127.0.0.1:${typeof address === 'object' ? address?.port : address}`;

    const mutation = await fetch(`${origin}/api/source-control/command`, {
      body: '{"command":"detect-all"}',
      headers: { 'content-type': 'application/json', origin, 'sec-fetch-site': 'same-origin' },
      method: 'POST',
    });
    expect(await mutation.json()).toEqual({
      body: { command: 'detect-all' },
      host: new URL(origin).host,
      origin,
      path: '/api/source-control/command',
      site: 'same-origin',
    });

    const page = new AbortController();
    const events = await fetch(`${origin}/api/source-control`, { signal: page.signal });
    const first = await events.body?.getReader().read();
    expect(new TextDecoder().decode(first?.value)).toBe('event: snapshot\n\n');
    // The web server and the engine hold a place for each page that listens.
    page.abort();
    const deadline = Date.now() + 2000;
    while (!hasLeft && Date.now() < deadline) {
      await Bun.sleep(10);
    }
    expect(hasLeft).toBe(true);
  } finally {
    await server.close();
    await rm(root, { force: true, recursive: true });
  }
});

test('a build works in no directory of the development server, which goes on meanwhile', async () => {
  process.env[ADDRESS] = 'http://127.0.0.1:1';
  const configFile = path.join(import.meta.dirname, '../vite.static.config.ts');
  const root = path.dirname(configFile);
  const [served, built] = await Promise.all([
    resolveConfig({ configFile, logLevel: 'silent', root }, 'serve'),
    resolveConfig({ configFile, logLevel: 'silent', root }, 'build'),
  ]);
  expect(path.relative(root, served.cacheDir)).toBe('.svelte-kit/static-dev/vite');
  expect(path.relative(root, built.cacheDir)).toBe('.svelte-kit/static/vite');
});

test('there are no pages without a web server to ask', () => {
  expect(() => developmentServer(undefined)).toThrow('bun run dev');
});
