import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ShellDescription } from '../../static-app/shell-adapter';

/**
 * The pages of a static build, given as `ai-usage-web` gives them (`crates/ai-usage-web/src/pages.rs`): the one document
 * for each address of a page, and for an address without a page with a 404, and each file under its own path.
 */

const BUILT = '/_app/';
const IMMUTABLE = '/_app/immutable/';
const COMPRESSED = /\.(?:br|gz)$/u;
/** The tests open them to see the page for an address without one. Any other 404 fails them (`browser-test.ts`). */
const ADDRESSES_WITHOUT_PAGE: ReadonlySet<string> = new Set(['/definitely-missing', '/skills/a/b/c/d']);
/** In the order of preference, with the ending of the form that the build writes beside each file. */
const ENCODINGS = [
  ['br', '.br'],
  ['gzip', '.gz'],
] as const;

type Forms = Readonly<Record<'' | '.br' | '.gz', Uint8Array<ArrayBuffer> | undefined>>;

export class UnusablePagesError extends Error {
  override readonly name = 'UnusablePagesError';
}

const formsIn = async (file: string): Promise<Forms> => {
  const read = async (ending: string): Promise<Uint8Array<ArrayBuffer> | undefined> => {
    const content = Bun.file(`${file}${ending}`);
    return (await content.exists()) ? await content.bytes() : undefined;
  };
  const [plain, brotli, gzip] = await Promise.all([read(''), read('.br'), read('.gz')]);
  return { '': plain, '.br': brotli, '.gz': gzip };
};

/** Every file under the path it is asked at. They are all read at once, so a build that follows changes none of them. */
const filesIn = async (directory: string): Promise<ReadonlyMap<string, Forms>> => {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)));
  const written = new Set(names);
  const originals = names.filter((name) => !(COMPRESSED.test(name) && written.has(name.slice(0, -3))));
  return new Map(
    await Promise.all(originals.map(async (name) => [`/${name}`, await formsIn(path.join(directory, name))] as const)),
  );
};

const descriptionIn = async (directory: string): Promise<ShellDescription> => {
  try {
    return JSON.parse(await readFile(path.join(directory, 'shell.json'), 'utf8'));
  } catch (cause) {
    throw new UnusablePagesError(`There are no pages in ${directory}.`, { cause });
  }
};

/** As the application reads an address: it decodes it before it looks for the page. */
const partsOf = (pathname: string): readonly string[] | null => {
  try {
    return pathname.split('/').map(decodeURIComponent);
  } catch {
    return null;
  }
};

/** A parameter takes any text that is not empty. Every other part of an address is itself. */
const holdsPage = (routes: ShellDescription['documentRoutes'], parts: readonly string[]): boolean =>
  routes.some((route) => {
    const known = route.split('/');
    return (
      known.length === parts.length &&
      known.every((part, index) => (part.startsWith('{') ? parts[index] !== '' : part === parts[index]))
    );
  });

const answerWith = (forms: Forms, request: Request, status: number, headers: Record<string, string>): Response => {
  const accepted = request.headers.get('accept-encoding') ?? '';
  const [encoding, ending] = ENCODINGS.find(([name, form]) => accepted.includes(name) && forms[form]) ?? [];
  return new Response(forms[ending ?? ''], {
    headers: {
      ...headers,
      ...(encoding === undefined ? {} : { 'content-encoding': encoding }),
      vary: 'accept-encoding',
    },
    status,
  });
};

export interface Pages {
  readonly answer: (request: Request, url: URL) => Response;
}

/** Takes the pages for tests, or those of the demo. The pages of the product are for no test server. */
export const openPages = async (directory: string, kind: 'demo' | 'tests'): Promise<Pages> => {
  const description = await descriptionIn(directory);
  if (kind === 'tests' ? description.forTestsOnly !== true : description.demo === null) {
    throw new UnusablePagesError(`The pages in ${directory} are not those of the ${kind}.`);
  }
  const [shell, files] = await Promise.all([
    formsIn(path.join(directory, 'shell.html')),
    filesIn(path.join(directory, 'client')),
  ]);
  const leftOut = description.demo?.managementPaths ?? [];
  const shellAnswer = (request: Request, status: number, headers: Record<string, string> = {}): Response =>
    answerWith(shell, request, status, {
      ...headers,
      'cache-control': 'no-cache',
      'content-security-policy': description.contentSecurityPolicy,
      'content-type': 'text/html',
    });

  const fileAnswer = (request: Request, name: string): Response => {
    const file = files.get(name);
    if (file !== undefined) {
      return answerWith(file, request, 200, {
        'cache-control': name.startsWith(IMMUTABLE) ? 'public,max-age=31536000,immutable' : 'no-cache',
        'content-type': Bun.file(name).type,
      });
    }
    if (name.startsWith(BUILT)) {
      return new Response(null, { headers: { 'cache-control': 'no-store' }, status: 404 });
    }
    return shellAnswer(
      request,
      404,
      ADDRESSES_WITHOUT_PAGE.has(name) ? { 'x-ai-usage-expected-error': 'not-found-fixture' } : {},
    );
  };

  const answer = (request: Request, url: URL): Response => {
    if (leftOut.some((root) => url.pathname === root || url.pathname.startsWith(`${root}/`))) {
      return new Response(null, { headers: { location: '/' }, status: 307 });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { headers: { allow: 'GET,HEAD' }, status: 405 });
    }
    const parts = partsOf(url.pathname);
    if (parts === null) {
      return new Response('This address cannot be read.\n', {
        headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' },
        status: 400,
      });
    }
    if (holdsPage(description.documentRoutes, parts)) {
      return shellAnswer(request, 200);
    }
    if (parts.at(-1) === '' && holdsPage(description.documentRoutes, parts.slice(0, -1))) {
      const location = `${url.pathname.slice(0, -1)}${url.search}`;
      return new Response(null, { headers: { location }, status: 308 });
    }
    return fileAnswer(request, parts.join('/'));
  };
  return { answer };
};
