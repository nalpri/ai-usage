import { describe, expect, test } from 'bun:test';
import { createReportNavigation } from '../report/composition/report-navigation';
import {
  type SessionRoute,
  sessionListUrl,
  sessionRouteFor,
  sessionRoutePathname,
} from '../sessions/detail/session-route';
import {
  activeReportTab,
  ensureHistoryEntryKey,
  errorDocumentTitle,
  isActiveReportTab,
  isActiveShellDestination,
  isManagementPath,
  mobileNavigationFor,
  navigationTypeForScroll,
  type RoutedPage,
  reportDestinationHeading,
  reportDestinationUrl,
  reportExtraDestinations,
  reportTabs,
  routedPageUrl,
  routedReportDetail,
  shellLocationFor,
  shellManagementDestinations,
  shellPageFor,
  shouldPreserveReportScroll,
  workDestination,
} from './navigation';
import { createShellNavigationOwner } from './navigation-owner-context';

/**
 * The page SvelteKit renders for an address, read from SvelteKit's own matcher: the route table its
 * `svelte-kit sync` generated (in the order the router tries it), its pattern parser, and the
 * `decode_pathname` + `find_route` pair its server and client routers both run. A hand-written route
 * id here could agree with the shell for the wrong reason; this is the router the page follows.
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

const routedPage = (address: string): RoutedPage & { readonly url: URL } => {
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

const mobileFor = (address: string, mode: Parameters<typeof mobileNavigationFor>[1], reportAddress = address) =>
  mobileNavigationFor(routedPage(address), mode, new URL(reportAddress, 'http://localhost'));

describe('Svelte application shell navigation', () => {
  test.each(['live', 'e2e', 'demo'] as const)(
    'keeps five mobile slots and Campaigns in overflow in %s mode',
    (mode) => {
      const navigation = mobileFor('/work', mode);
      expect([...navigation.primary.map(({ label }) => label), 'Manage']).toEqual([
        'Work',
        'Overview',
        'Sessions',
        'Analysis',
        'Manage',
      ]);
      expect(navigation.primary.filter(({ active }) => active).map(({ label }) => label)).toEqual(['Work']);
      expect(navigation.overflow[0]?.label).toBe('Campaigns');
      expect(navigation.manageActive).toBe(false);
    },
  );

  test('keeps Work active on the session intake below it', () => {
    const navigation = mobileFor('/work/sessions', 'live');
    expect(navigation.primary.filter(({ active }) => active).map(({ label }) => label)).toEqual(['Work']);
  });

  test('hides business management destinations in demo while retaining Campaigns and Observatory access', () => {
    const address = '/campaigns?range=all&machine=%5B%22demo%22%5D';
    const demo = mobileFor(address, 'demo');
    expect(demo.overflow.map(({ label }) => label)).toEqual(['Campaigns', 'Observatory']);
    expect(demo.overflow[0]?.href).toBe(address);
    expect(demo.manageActive).toBe(true);
    expect(mobileFor(address, 'live').overflow.map(({ label }) => label)).toEqual([
      'Campaigns',
      'Observatory',
      'Skills',
      'Sync',
      'Sources',
      'Delegation',
    ]);
  });

  test('publishes Delegation as a management destination that demo hides', () => {
    expect(shellManagementDestinations.find(({ href }) => href === '/delegation')).toEqual({
      href: '/delegation',
      icon: 'delegation',
      label: 'Delegation',
    });
    expect(isManagementPath('/delegation')).toBe(true);
    expect(isManagementPath('/delegations')).toBe(false);
    expect(mobileFor('/delegation?section=rules', 'live').manageActive).toBe(true);
    expect(mobileFor('/delegation', 'demo').manageActive).toBe(false);
  });

  test('preserves report filters and identifies the active direct or overflow destination', () => {
    const url = new URL('http://localhost/campaigns?tab=projects&range=all&foreign=kept');
    const navigation = mobileFor(url.href, 'live');
    expect(navigation.primary.some(({ active }) => active)).toBe(false);
    expect(navigation.manageActive).toBe(true);
    expect(navigation.primary.find(({ label }) => label === 'Analysis')?.href).toBe(
      reportDestinationUrl(url, 'breakdown').href,
    );
    expect(mobileFor('/sources', 'live').manageActive).toBe(true);
    expect(mobileFor('/skills/projects/key', 'live').manageActive).toBe(true);
    // A not-found page below Skills is not Skills.
    expect(mobileFor('/skills/project', 'live').manageActive).toBe(false);
    expect(mobileFor('/sources', 'demo').manageActive).toBe(false);
    expect(mobileFor('/campaigns-copy', 'live').manageActive).toBe(false);
    const reportDetail = mobileFor('/campaigns/id?tab=sessions', 'live');
    expect(reportDetail.primary.filter(({ active }) => active).map(({ label }) => label)).toEqual(['Sessions']);
    expect(reportDetail.manageActive).toBe(false);
  });
  test('publishes Work without changing report or management identities', () => {
    expect(workDestination).toEqual({ href: '/work', icon: 'work', label: 'Work' });
    expect(isManagementPath('/work')).toBe(false);
    expect(shouldPreserveReportScroll(new URL('http://localhost/work'), new URL('http://localhost/'))).toBe(false);
  });
  test('names the report views on the address the report is heading to, and marks the current one', () => {
    const navigation = mobileFor('/?tab=sessions', 'live', '/?tab=sessions&q=report&range=2026-01-20..2026-05-18');
    const views = navigation.primary.filter(({ label }) => label !== 'Work');
    expect(views.map(({ href }) => new URL(href).searchParams.get('q'))).toEqual(['report', 'report', 'report']);
    expect(views.map(({ href }) => new URL(href).searchParams.get('range'))).toEqual([
      '2026-01-20..2026-05-18',
      '2026-01-20..2026-05-18',
      '2026-01-20..2026-05-18',
    ]);
    expect(views.find(({ active }) => active)?.label).toBe('Sessions');
    // Pages that are not report views keep the current address: the page is leaving.
    expect(navigation.overflow.every(({ href }) => !href.includes('q=report'))).toBe(true);
  });

  test('reuses the frozen dashboard codec and preserves unrelated URL state', () => {
    const current = new URL('http://127.0.0.1/?tab=sessions&machine=%5B%22m1%22%5D&foreign=kept#anchor');
    const breakdown = reportDestinationUrl(current, 'breakdown');

    expect(breakdown.pathname).toBe('/');
    expect(activeReportTab(breakdown)).toBe('breakdown');
    expect(breakdown.searchParams.get('machine')).toBe('["m1"]');
    expect(breakdown.searchParams.get('foreign')).toBe('kept');
    expect(breakdown.hash).toBe('#anchor');
    expect(reportDestinationUrl(breakdown, 'overview').searchParams.has('tab')).toBe(false);
  });

  test('classifies management routes without matching similarly prefixed paths', () => {
    expect(isManagementPath('/skills/projects/demo')).toBe(true);
    expect(isManagementPath('/sources')).toBe(true);
    expect(isManagementPath('/skills-copy')).toBe(false);
    expect(isActiveShellDestination(shellPageFor(routedPage('/sync')), '/sync')).toBe(true);
    expect(isActiveShellDestination(shellPageFor(routedPage('/synchronize')), '/sync')).toBe(false);
    expect(isActiveShellDestination(shellPageFor(routedPage('/sync/history')), '/sync')).toBe(false);
  });

  test('owns stable history-entry keys and keeps existing page state', () => {
    let next = 0;
    const createKey = (): string => `entry-${++next}`;
    const first = ensureHistoryEntryKey({ retained: true }, createKey);
    const repeated = ensureHistoryEntryKey(first.state, createKey);

    expect(first).toEqual({ key: 'entry-1', state: { aiUsageNavigationKey: 'entry-1', retained: true } });
    expect(repeated.key).toBe('entry-1');
    expect(next).toBe(1);
  });

  test('adapts navigation kinds and preserves only intra-report scroll', () => {
    expect(navigationTypeForScroll('popstate')).toBe('popstate');
    expect(navigationTypeForScroll('unknown')).toBe('link');
    expect(
      shouldPreserveReportScroll(new URL('http://localhost/?tab=overview'), new URL('http://localhost/?tab=sessions')),
    ).toBe(true);
    expect(shouldPreserveReportScroll(new URL('http://localhost/'), new URL('http://localhost/skills'))).toBe(false);
    // Opening or closing a session or campaign panel stays on the same mounted report.
    expect(
      shouldPreserveReportScroll(
        new URL('http://localhost/?tab=sessions'),
        new URL('http://localhost/sessions/row-1?tab=sessions'),
      ),
    ).toBe(true);
    expect(
      shouldPreserveReportScroll(new URL('http://localhost/campaigns/c-1?tab=sessions'), new URL('http://localhost/')),
    ).toBe(true);
    expect(
      shouldPreserveReportScroll(new URL('http://localhost/sessions/row-1'), new URL('http://localhost/sync')),
    ).toBe(false);
  });
});

describe('report destination headings', () => {
  test('names the destination, never the product', () => {
    expect(reportDestinationHeading('overview')).toBe('Usage overview');
    expect(reportDestinationHeading('sessions')).toBe('Sessions');
    expect(reportDestinationHeading('breakdown')).toBe('Analysis');
  });
});

describe('shell location', () => {
  const locationFor = (path: string) => shellLocationFor(routedPage(path));

  test.each([
    ['/', ['Overview'], 'Overview · ai-usage'],
    ['/?tab=sessions', ['Sessions'], 'Sessions · ai-usage'],
    ['/?tab=models', ['Analysis'], 'Analysis · ai-usage'],
    ['/?tab=projects&range=all', ['Analysis'], 'Analysis · ai-usage'],
    ['/sessions/abc?tab=sessions', ['Sessions', 'Session'], 'Session · ai-usage'],
    ['/campaigns', ['Campaigns'], 'Campaigns · ai-usage'],
    ['/campaigns/key', ['Campaigns', 'Campaign'], 'Campaign · ai-usage'],
    ['/observatory', ['Observatory'], 'Observatory · ai-usage'],
    ['/work', ['Work'], 'Work · ai-usage'],
    ['/work/sessions', ['Work', 'Session intake'], 'Session intake · ai-usage'],
    ['/skills', ['Skills'], 'Skills · ai-usage'],
    ['/skills/global/x', ['Skills'], 'Skills · ai-usage'],
    ['/skills/global', ['Skills'], 'Skills · ai-usage'],
    ['/skills/matrix', ['Skills'], 'Skills · ai-usage'],
    ['/skills/projects/key', ['Skills'], 'Skills · ai-usage'],
    ['/skills/projects/key/x', ['Skills'], 'Skills · ai-usage'],
    // Below Skills, only its route shapes take its name; anything else is a not-found page.
    ['/skills/no-such-route', ['ai-usage'], 'ai-usage'],
    ['/skills/global/x/y', ['ai-usage'], 'ai-usage'],
    ['/skills/projects', ['ai-usage'], 'ai-usage'],
    ['/skills/projects/key/x/y', ['ai-usage'], 'ai-usage'],
    ['/sync', ['Sync'], 'Sync · ai-usage'],
    ['/sources', ['Sources'], 'Sources · ai-usage'],
    ['/delegation', ['Delegation'], 'Delegation · ai-usage'],
    ['/unknown', ['ai-usage'], 'ai-usage'],
    ['/campaigns-copy', ['ai-usage'], 'ai-usage'],
    // A destination without child routes does not name an address below it (a not-found page).
    ['/observatory/x', ['ai-usage'], 'ai-usage'],
    ['/sync/x', ['ai-usage'], 'ai-usage'],
    ['/sources/x', ['ai-usage'], 'ai-usage'],
    ['/delegation/x', ['ai-usage'], 'ai-usage'],
  ] as const)('names %s by its destination', (path, breadcrumb, documentTitle) => {
    expect(locationFor(path)).toEqual({ breadcrumb, documentTitle });
  });

  test('never falls back to a generic workspace name', () => {
    for (const path of ['/', '/work/other', '/unknown', '/sessions/a', '/campaigns/b', '/skills/matrix']) {
      const location = locationFor(path);
      expect(JSON.stringify(location)).not.toContain('Workspace');
    }
  });

  test('names error documents by status', () => {
    expect(errorDocumentTitle(404)).toBe('Not found · ai-usage');
    expect(errorDocumentTitle(500)).toBe('Error · ai-usage');
    expect(errorDocumentTitle(403)).toBe('Error · ai-usage');
  });

  test('gives Observatory its own icon, in the rail table and the mobile overflow', () => {
    expect(reportExtraDestinations.map(({ label, icon }) => [label, icon])).toEqual([
      ['Campaigns', 'campaigns'],
      ['Observatory', 'observatory'],
    ]);
    const overflow = mobileFor('/observatory?range=all', 'live').overflow;
    const observatory = overflow.find(({ label }) => label === 'Observatory');
    expect(observatory).toMatchObject({ active: true, href: '/observatory?range=all', icon: 'observatory' });
  });
});

/**
 * One reading of the page on screen. Every row's route id and params come from SvelteKit's matcher
 * (`routedPage`), so the name, the breadcrumb, the active rail item (desktop and mobile take the same
 * two checks) and the opened panel follow the page the router renders, whatever text the address uses.
 */
describe('the page the router matched', () => {
  const panelOf = (route: SessionRoute | null): string | null => {
    if (route === null) {
      return null;
    }
    return route.kind === 'session' ? `session:${route.rowId}` : `campaign:${route.campaignKey}`;
  };
  const railDestinations = [
    workDestination,
    ...reportTabs,
    ...reportExtraDestinations,
    ...shellManagementDestinations,
  ] as const;

  // [address, route id the router matched, title, breadcrumb, active rail item, opened panel]
  test.each([
    ['/', '/(report)', 'Overview · ai-usage', ['Overview'], 'Overview', null],
    ['/?tab=sessions', '/(report)', 'Sessions · ai-usage', ['Sessions'], 'Sessions', null],
    [
      '/sessions/abc',
      '/(report)/sessions/[rowId]',
      'Session · ai-usage',
      ['Sessions', 'Session'],
      'Overview',
      'session:abc',
    ],
    [
      '/sessions/a%2Fb',
      '/(report)/sessions/[rowId]',
      'Session · ai-usage',
      ['Sessions', 'Session'],
      'Overview',
      'session:a/b',
    ],
    [
      '/sessions/a%25b',
      '/(report)/sessions/[rowId]',
      'Session · ai-usage',
      ['Sessions', 'Session'],
      'Overview',
      'session:a%b',
    ],
    [
      '/%73essions/abc',
      '/(report)/sessions/[rowId]',
      'Session · ai-usage',
      ['Sessions', 'Session'],
      'Overview',
      'session:abc',
    ],
    ['/campaigns', '/campaigns', 'Campaigns · ai-usage', ['Campaigns'], 'Campaigns', null],
    [
      '/campaigns/k',
      '/(report)/campaigns/[campaignKey]',
      'Campaign · ai-usage',
      ['Campaigns', 'Campaign'],
      'Overview',
      'campaign:k',
    ],
    ['/skills', '/skills', 'Skills · ai-usage', ['Skills'], 'Skills', null],
    ['/skills/matrix', '/skills/matrix', 'Skills · ai-usage', ['Skills'], 'Skills', null],
    ['/skills/global', '/skills/global', 'Skills · ai-usage', ['Skills'], 'Skills', null],
    ['/skills/%67lobal', '/skills/global', 'Skills · ai-usage', ['Skills'], 'Skills', null],
    ['/skills/global/x', '/skills/global/[skillName]', 'Skills · ai-usage', ['Skills'], 'Skills', null],
    [
      '/skills/projects/p/x',
      '/skills/projects/[projectKey]/[skillName]',
      'Skills · ai-usage',
      ['Skills'],
      'Skills',
      null,
    ],
    ['/skills/global%2Fx', null, 'ai-usage', ['ai-usage'], null, null],
    ['/skills/%2567lobal', null, 'ai-usage', ['ai-usage'], null, null],
    ['/skills/a/b/c/d', null, 'ai-usage', ['ai-usage'], null, null],
    ['/sync/x', null, 'ai-usage', ['ai-usage'], null, null],
    ['/work', '/work', 'Work · ai-usage', ['Work'], 'Work', null],
    ['/work/sessions', '/work/sessions', 'Session intake · ai-usage', ['Work', 'Session intake'], 'Work', null],
    ['/w%6Frk/sessions', '/work/sessions', 'Session intake · ai-usage', ['Work', 'Session intake'], 'Work', null],
    ['/observatory', '/observatory', 'Observatory · ai-usage', ['Observatory'], 'Observatory', null],
    ['/%6Fbservatory', '/observatory', 'Observatory · ai-usage', ['Observatory'], 'Observatory', null],
    ['/%E0%A4%A', null, 'ai-usage', ['ai-usage'], null, null],
  ] as const)(
    '%s renders %s and is named, marked and opened as that page',
    (address, routeId, title, breadcrumb, active, panel) => {
      const page = routedPage(address);
      const shellPage = shellPageFor(page);
      const desktopActive = railDestinations
        .filter((destination) =>
          'tab' in destination
            ? isActiveReportTab(shellPage, destination.tab)
            : isActiveShellDestination(shellPage, destination.href),
        )
        .map(({ label }) => label);
      const mobile = mobileFor(address, 'live');
      const mobileActive = [...mobile.primary, ...mobile.overflow]
        .filter((item) => item.active)
        .map(({ label }) => label);

      expect(page.route.id).toBe(routeId);
      expect(shellLocationFor(page)).toEqual({ breadcrumb, documentTitle: title });
      expect(desktopActive).toEqual(active === null ? [] : [active]);
      expect(mobileActive).toEqual(active === null ? [] : [active]);
      expect(panelOf(routedReportDetail(page))).toBe(panel);
    },
  );

  // The panel opened from the matched params must be the row the app's own detail links name: the
  // links are built with `sessionRoutePathname`, and the target readers still read them by URL.
  test.each([
    { kind: 'session', rowId: 'abc' },
    { kind: 'session', rowId: 'a/b' },
    { kind: 'session', rowId: 'a%b' },
    { kind: 'session', rowId: 'a%2Fb' },
    { kind: 'session', rowId: 'codex:2026-12-01 row?#é' },
    { campaignKey: 'k', kind: 'campaign' },
    { campaignKey: 'project/one%20two', kind: 'campaign' },
  ] as const satisfies readonly SessionRoute[])('opens the panel %o its canonical address names', (route) => {
    const pathname = sessionRoutePathname(route);

    expect(routedReportDetail(routedPage(pathname))).toEqual(route);
    expect(sessionRouteFor(pathname)).toEqual(route);
  });

  test('a matched detail route without its parameter is a defect, not a closed panel', () => {
    expect(() =>
      routedReportDetail({ params: {}, route: { id: '/(report)/sessions/[rowId]' }, url: { search: '' } }),
    ).toThrow('carries no rowId parameter');
  });
});

// The report builds its next addresses (filters, the list it closes to, the neighbour it browses
// to) and decides its history on the page on screen. On an address the router matched from encoded
// letters, that page is the canonical address of the panel it opened, never the typed text.
describe('the address the report builds on', () => {
  test.each([
    ['/%73essions/abc?tab=sessions#row', '/sessions/abc?tab=sessions#row'],
    ['/sessions/a%2Fb?range=7d', '/sessions/a%2Fb?range=7d'],
    ['/sessions/a%25b', '/sessions/a%25b'],
    ['/%63ampaigns/k', '/campaigns/k'],
    ['/?tab=sessions', '/?tab=sessions'],
    ['/%6Fbservatory', '/%6Fbservatory'],
    ['/skills/a/b/c/d', '/skills/a/b/c/d'],
  ])('%s is built on as %s', (address, expected) => {
    const url = routedPageUrl(routedPage(address));

    expect(`${url.pathname}${url.search}${url.hash}`).toBe(expected);
  });

  test('closing or filtering a direct detail on an encoded address replaces its entry', async () => {
    const page = routedPage('/%73essions/abc?tab=sessions');
    const calls: unknown[] = [];
    const goto = createReportNavigation({
      currentState: () => ({}),
      currentUrl: () => routedPageUrl(page),
      goto: (_url, options) => {
        calls.push(options);
        return Promise.resolve();
      },
    });
    const current = routedPageUrl(page);
    const filtered = new URL(current);
    filtered.searchParams.set('range', '7d');

    await goto(sessionListUrl(current), { reset: false });
    await goto(filtered, { reset: false });

    expect(calls).toEqual([
      { replace: true, reset: false, state: {} },
      { replace: true, reset: false, state: {} },
    ]);
  });

  test('a filter change from an encoded detail address keeps the report heading while it is on its way', () => {
    const page = routedPage('/%73essions/abc?tab=sessions');
    const owner = createShellNavigationOwner({
      currentUrl: () => routedPageUrl(page),
      goto: () => new Promise<void>(() => undefined),
    });
    const filtered = owner.headingUrl();
    expect(filtered).not.toBeNull();
    filtered?.searchParams.set('range', '7d');

    owner.goto(filtered ?? '/').catch(() => undefined);

    expect(owner.headingUrl()?.href).toBe('http://localhost/sessions/abc?tab=sessions&range=7d');
  });
});
