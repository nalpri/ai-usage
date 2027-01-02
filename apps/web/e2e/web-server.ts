import path from 'node:path';
import { parseArgs } from 'node:util';
import { openPages, type Pages } from './fixtures/pages.server';
import { sourceControlCommand, sourceControlEvents } from './fixtures/source-control-api.server';
import { createSourceControlFixture } from './fixtures/source-control-fixture.server';
import { createWebApiFixture } from './fixtures/web-api.server';

/**
 * The web server of the browser tests. It gives the pages that `static-app/build.ts --e2e` makes, as `ai-usage-web`
 * gives those of the product, and answers the API with made-up data. It reads and writes nothing of this machine.
 */

/** A spec sends it with its pages to see the demo: the pages of `static-app/build.ts --demo`, and nothing to manage. */
export const MODE_HEADER = 'x-ai-usage-sveltekit-mode';

const SECURITY_HEADERS = { 'referrer-policy': 'same-origin', 'x-content-type-options': 'nosniff' } as const;
const NOT_FOUND = { headers: { 'cache-control': 'no-store' }, status: 404 } as const;
const TASKS = '/api/v1/workThreads/';
const TRANSFER = '/api/manual-merge/';

const OF_API = /^\/(?:api|rpc)(?:\/|$)/u;

export interface WebServer {
  readonly origin: string;
  readonly stop: () => Promise<void>;
}

export const startWebServer = async ({
  directory,
  port,
}: {
  /** What holds the builds, `static-e2e` and `static-demo`. */
  readonly directory: string;
  readonly port: number;
}): Promise<WebServer> => {
  const pages = await openPages(path.join(directory, 'static-e2e'), 'tests');
  let pagesOfDemo: Promise<Pages> | undefined;
  const sources = createSourceControlFixture();
  const api = createWebApiFixture();
  const apiOfDemo = createWebApiFixture();

  const answerOfDemo = async (request: Request, url: URL): Promise<Response> => {
    if (url.pathname.startsWith(TASKS)) {
      return await apiOfDemo(request, url.pathname);
    }
    if (OF_API.test(url.pathname)) {
      return new Response(null, NOT_FOUND);
    }
    pagesOfDemo ??= openPages(path.join(directory, 'static-demo'), 'demo');
    return (await pagesOfDemo).answer(request, url);
  };

  const answer = async (request: Request, url: URL): Promise<Response> => {
    if (request.headers.get(MODE_HEADER) === 'demo') {
      return await answerOfDemo(request, url);
    }
    if (!OF_API.test(url.pathname)) {
      return pages.answer(request, url);
    }
    if (url.pathname === '/api/source-control') {
      return sourceControlEvents(sources);
    }
    if (url.pathname === '/api/source-control/command') {
      return await sourceControlCommand(sources, request);
    }
    if (url.pathname.startsWith(TRANSFER)) {
      const error = {
        message: 'These pages have no history to give or to take.',
        reason: 'not-available',
        tag: 'ManualMergeTransportError',
      };
      return Response.json({ error, ok: false }, { headers: NOT_FOUND.headers, status: 503 });
    }
    return await api(request, url.pathname);
  };

  const server = Bun.serve({
    fetch: async (request, self) => {
      const url = new URL(request.url);
      if (url.pathname === '/api/source-control') {
        // Its events go on for as long as the page is open.
        self.timeout(request, 0);
      }
      const response = await answer(request, url);
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
        response.headers.set(name, value);
      }
      return response;
    },
    hostname: '127.0.0.1',
    port,
  });
  return { origin: server.url.origin, stop: () => server.stop(true) };
};

if (import.meta.main) {
  const { port } = parseArgs({ options: { port: { type: 'string' } } }).values;
  const { origin } = await startWebServer({
    directory: path.resolve(import.meta.dirname, '../.output-build'),
    port: Number(port),
  });
  process.stdout.write(`The pages of the browser tests are on ${origin}/\n`);
}
