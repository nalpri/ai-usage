import type { RoutedPage } from './navigation';

/**
 * The page SvelteKit renders for an address, read from SvelteKit's own matcher: the route table its
 * `svelte-kit sync` generated (in the order the router tries it), its pattern parser, and the
 * `decode_pathname` + `find_route` pair its server and client routers both run. A hand-written route
 * id in a test could agree with the shell for the wrong reason; this is the router the page follows.
 */
interface KitRoute {
  readonly id: string;
  readonly params: unknown;
  readonly pattern: RegExp;
}
interface KitMatcher {
  readonly decodePathname: (pathname: string) => string;
  readonly findRoute: (
    path: string,
    routes: readonly KitRoute[],
    matchers: unknown,
  ) => { readonly params: Record<string, string>; readonly route: KitRoute } | null;
  readonly matchers: unknown;
  readonly routes: readonly KitRoute[];
}

const field = (module: unknown, name: string): unknown => {
  if (typeof module !== 'object' || module === null || !(name in module)) {
    throw new Error(`The SvelteKit module does not export ${name}; did \`svelte-kit sync\` run?`);
  }
  return (module as Record<string, unknown>)[name];
};

const kitMatcher = async (): Promise<KitMatcher> => {
  const kitEntry = import.meta.resolve('@sveltejs/kit');
  const routing: unknown = await import(new URL('../utils/routing.js', kitEntry).href);
  const url: unknown = await import(new URL('../utils/url.js', kitEntry).href);
  // `bun run test` runs `svelte-kit sync` (phase `check`) first; it writes the client route table.
  const app: unknown = await import(
    new URL('../../../../.svelte-kit/check/generated/build/client/app.js', import.meta.url).href
  );
  const parseRouteId = field(routing, 'parse_route_id') as (id: string) => Omit<KitRoute, 'id'>;
  const dictionary = field(app, 'dictionary') as Record<string, unknown>;
  return {
    decodePathname: field(url, 'decode_pathname') as KitMatcher['decodePathname'],
    findRoute: field(routing, 'find_route') as KitMatcher['findRoute'],
    matchers: field(app, 'matchers'),
    routes: Object.keys(dictionary).map((id) => ({ id, ...parseRouteId(id) })),
  };
};
const kit = await kitMatcher();

/** SvelteKit's match of `address`, shaped like `page` from `$app/state` or one end of a navigation. */
export const routedPage = (address: string): RoutedPage & { readonly url: URL } => {
  const url = new URL(address, 'http://localhost');
  let path: string;
  try {
    path = kit.decodePathname(url.pathname);
  } catch {
    // A malformed escape: SvelteKit matches no route and renders its error page.
    return { params: {}, route: { id: null }, url };
  }
  const match = kit.findRoute(path, kit.routes, kit.matchers);
  return {
    params: match?.params ?? {},
    route: { id: (match?.route.id ?? null) as RoutedPage['route']['id'] },
    url,
  };
};
