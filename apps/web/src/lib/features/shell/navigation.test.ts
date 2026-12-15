import { describe, expect, test } from 'bun:test';
import { createReportNavigation } from '../report/composition/report-navigation';
import {
  type SessionRoute,
  sessionListUrl,
  sessionRouteFor,
  sessionRoutePathname,
} from '../sessions/detail/session-route';
import { routedPage } from './kit-router.fixture';
import {
  activeReportTab,
  destinationHref,
  ensureHistoryEntryKey,
  errorDocumentTitle,
  isActiveReportTab,
  isActiveShellDestination,
  isManagementPath,
  mobileNavigationFor,
  navigationTypeForScroll,
  quotaFocus,
  reportDestinationHeading,
  reportDestinationUrl,
  reportExtraDestinations,
  reportTabs,
  reportTabUrl,
  routedPageUrl,
  routedReportDetail,
  shellLocationFor,
  shellManagementDestinations,
  shellPageFor,
  shouldPreserveReportScroll,
  workDestination,
} from './navigation';
import { createShellNavigationOwner } from './navigation-owner-context';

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
      'Quotas',
    ]);
  });

  test('marks Quotas in Manage even on provider links and leaves quota parameters on that page', () => {
    const quotas = '/quotas?provider=claude&period=24h&range=7d&analysis.q=report';
    const navigation = mobileFor(quotas, 'live');
    expect(navigation.manageActive).toBe(true);
    expect(navigation.overflow.filter(({ active }) => active)).toEqual([
      { active: true, href: '/quotas?range=7d&analysis.q=report', icon: 'quotas', label: 'Quotas' },
    ]);
    expect(navigation.primary.find(({ label }) => label === 'Overview')?.href).toBe(
      'http://localhost/?range=7d&q=report',
    );
    expect(mobileFor(quotas, 'demo').manageActive).toBe(false);
  });

  test('an explicit ring includes its harness and preserves existing selection', () => {
    const address = '/?range=all&harness=%5B%22Codex%22%5D&machine=%5B%22office%22%5D';
    const href = destinationHref(routedPage(address), '/quotas?provider=claude');
    const target = new URL(href, 'http://localhost');
    expect(target.searchParams.get('range')).toBe('all');
    expect(target.searchParams.get('machine')).toBe('["office"]');
    expect(target.searchParams.get('harness')).toBe('["Codex","Claude Code"]');
    expect(quotaFocus(target)).toBe('claude');
    target.searchParams.set('harness', '["OpenCode"]');
    expect(quotaFocus(target)).toBe('opencode');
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

  test('carries the selection to the report views and identifies the active direct or overflow destination', () => {
    const url = new URL('http://localhost/campaigns?tab=projects&range=all&foreign=kept');
    const navigation = mobileFor(url.href, 'live');
    expect(navigation.primary.some(({ active }) => active)).toBe(false);
    expect(navigation.manageActive).toBe(true);
    // Campaigns is another page than the report: its `tab` and foreign keys stay behind.
    expect(navigation.primary.find(({ label }) => label === 'Analysis')?.href).toBe(
      'http://localhost/?tab=models&range=all',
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
    expect(shouldPreserveReportScroll(routedPage('/work'), routedPage('/'))).toBe(false);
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
    // Every other link follows the same address: Campaigns and Observatory read the report filters,
    // the remaining pages park the report query separately from their local search.
    expect(navigation.overflow.map(({ href }) => href)).toEqual([
      '/campaigns?range=2026-01-20..2026-05-18&q=report',
      '/observatory?range=2026-01-20..2026-05-18&q=report',
      '/skills?range=2026-01-20..2026-05-18&analysis.q=report',
      '/sync?range=2026-01-20..2026-05-18&analysis.q=report',
      '/sources?range=2026-01-20..2026-05-18&analysis.q=report',
      '/delegation?range=2026-01-20..2026-05-18&analysis.q=report',
      '/quotas?range=2026-01-20..2026-05-18&analysis.q=report',
    ]);
    expect(navigation.primary[0]?.href).toBe('/work?range=2026-01-20..2026-05-18&analysis.q=report');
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
    expect(shouldPreserveReportScroll(routedPage('/?tab=overview'), routedPage('/?tab=sessions'))).toBe(true);
    expect(shouldPreserveReportScroll(routedPage('/'), routedPage('/skills'))).toBe(false);
    // Opening or closing a session or campaign panel stays on the same mounted report.
    expect(shouldPreserveReportScroll(routedPage('/?tab=sessions'), routedPage('/sessions/row-1?tab=sessions'))).toBe(
      true,
    );
    expect(shouldPreserveReportScroll(routedPage('/campaigns/c-1?tab=sessions'), routedPage('/'))).toBe(true);
    expect(shouldPreserveReportScroll(routedPage('/sessions/row-1'), routedPage('/sync'))).toBe(false);
  });

  describe('reads each end of a navigation as the router matched it', () => {
    /** The two ends SvelteKit hands `beforeNavigate`: `from` is the page on screen. */
    const preservesScroll = (from: string, to: string | null): boolean =>
      shouldPreserveReportScroll(routedPage(from), to === null ? null : routedPage(to));
    const encodedDetail = '/%73essions/abc?tab=sessions';
    const canonicalDetail = '/sessions/abc?tab=sessions';

    test.each([
      ['closes the panel', '/?tab=sessions'],
      ['browses to the next session', '/sessions/def?tab=sessions'],
      ['changes a filter', '/sessions/abc?tab=sessions&range=7d'],
    ] as const)('keeps the report scroll when a direct encoded detail %s, as on its canonical address', (_move, to) => {
      expect(preservesScroll(canonicalDetail, to)).toBe(true);
      expect(preservesScroll(encodedDetail, to)).toBe(true);
    });

    test('keeps the report scroll when going back to a typed address with an encoded letter', () => {
      expect(preservesScroll('/sessions/def?tab=sessions', encodedDetail)).toBe(true);
    });

    test('keeps a not-found end and leaving the app off the report, as before', () => {
      expect(preservesScroll(canonicalDetail, null)).toBe(false);
      expect(preservesScroll(canonicalDetail, '/sessions/%E0%A4%A')).toBe(false);
      expect(preservesScroll('/skills/a/b/c/d', '/')).toBe(false);
      expect(preservesScroll('/%6Fbservatory', '/')).toBe(false);
    });
  });
});

describe('links carry the selection across views', () => {
  const selection = 'range=7d&harness=%5B%22Codex%22%5D&origin=%5B%22human%22%5D&machine=%5B%22m1%22%5D';
  const everyDestination = [workDestination, ...reportExtraDestinations, ...shellManagementDestinations].map(
    ({ href }) => href,
  );
  const reportTabHref = (address: string, tab: Parameters<typeof reportTabUrl>[2]): string => {
    const url = reportTabUrl(routedPage(address), new URL(address, 'http://localhost'), tab);
    return `${url.pathname}${url.search}${url.hash}`;
  };

  test('every destination gets the selection of the report, and none of its presentation', () => {
    const report = routedPage(
      `/?tab=sessions&${selection}&sort=%7B%22id%22%3A%22cost%22%2C%22desc%22%3Atrue%7D&cols=%5B%22model%22%5D&foreign=1#anchor`,
    );
    expect(everyDestination.map((href) => destinationHref(report, href))).toEqual(
      everyDestination.map((href) => `${href}?${selection}`),
    );
  });

  test('analysis criteria are parked outside reports and restored on return', () => {
    const report = routedPage(`/?${selection}&q=report&filters=%7B%22model%22%3A%22gpt%22%7D&timeCell=MON-09`);
    const filters = `${selection}&q=report&filters=%7B%22model%22%3A%22gpt%22%7D&timeCell=MON-09`;
    expect(destinationHref(report, '/campaigns')).toBe(`/campaigns?${filters}`);
    expect(destinationHref(report, '/observatory')).toBe(`/observatory?${filters}`);
    expect(destinationHref(routedPage(`/observatory?${filters}&campaignView=timeline`), '/campaigns')).toBe(
      `/campaigns?${filters}`,
    );
    expect(reportTabHref(`/campaigns?${filters}&campaignView=timeline&selectedSession=s1`, 'sessions')).toBe(
      `/?tab=sessions&${filters}`,
    );
    const work = destinationHref(report, '/work');
    expect(new URL(work, 'http://localhost').searchParams.get('q')).toBeNull();
    expect(reportTabHref(`${work}&q=local`, 'overview')).toBe(`/?${filters}`);
  });

  test('a view with no use for the selection hands it on, without its own keys', () => {
    const work = `/work?view=pilot&q=payments&tab=done&task=t1&from=2026-01-01&to=2026-01-31&${selection}`;
    expect(destinationHref(routedPage(work), '/skills')).toBe(`/skills?${selection}`);
    // Work's `q` is not the report's search: it stops at Work.
    expect(destinationHref(routedPage(work), '/campaigns')).toBe(`/campaigns?${selection}`);
    expect(reportTabHref(work, 'overview')).toBe(`/?${selection}`);
    expect(reportTabHref(work, 'sessions')).toBe(`/?tab=sessions&${selection}`);
    expect(reportTabHref(work, 'breakdown')).toBe(`/?tab=models&${selection}`);
    expect(destinationHref(routedPage(`/delegation?section=rules&${selection}`), '/sync')).toBe(`/sync?${selection}`);
    expect(destinationHref(routedPage(`/skills/global/alpha?${selection}`), '/skills')).toBe(`/skills?${selection}`);
  });

  test('a selection set on Overview survives Overview, Work, Skills and back', () => {
    const overview = `/?${selection}`;
    const work = destinationHref(routedPage(overview), workDestination.href);
    const skills = destinationHref(routedPage(work), '/skills');
    const skill = destinationHref(routedPage(skills), '/skills/global/alpha');
    const delegation = destinationHref(routedPage(skill), '/delegation?section=rules');
    expect([work, skills, skill, delegation]).toEqual([
      `/work?${selection}`,
      `/skills?${selection}`,
      `/skills/global/alpha?${selection}`,
      `/delegation?section=rules&${selection}`,
    ]);
    expect(reportTabHref(delegation, 'overview')).toBe(overview);
  });

  test('a destination keeps its own query and fragment', () => {
    const work = routedPage(`/work?view=pilot&${selection}`);
    expect(destinationHref(work, '/work/sessions#work-delegations-heading')).toBe(
      `/work/sessions?${selection}#work-delegations-heading`,
    );
    expect(destinationHref(work, '/delegation?section=models')).toBe(`/delegation?section=models&${selection}`);
    expect(destinationHref(work, '/quotas?provider=codex')).toBe(`/quotas?provider=codex&${selection}`);
  });

  test('writes the selection canonically: a default leaves no parameter, a legacy form is rewritten', () => {
    expect(everyDestination.map((href) => destinationHref(routedPage('/?range=30d&harness=all'), href))).toEqual(
      everyDestination,
    );
    expect(destinationHref(routedPage('/?harness=Codex&range=2026-01-20..'), '/work')).toBe(
      '/work?range=2026-01-20..&harness=%5B%22Codex%22%5D',
    );
  });

  test('reads the selection on the address the page is heading to when one is given', () => {
    const report = routedPage('/?range=7d');
    expect(destinationHref(report, '/work', new URL('http://localhost/?range=90d'))).toBe('/work?range=90d');
  });

  describe('on the session intake, whose own filter uses the names harness and machine', () => {
    test('the carried selection passes through and the page filter never leaves', () => {
      const intake = routedPage(
        '/work/sessions?range=7d&harness=%5B%22Codex%22%5D&harness=claude,codex&machine=m1&attention=human-request&root=r1',
      );
      expect(destinationHref(intake, '/skills')).toBe('/skills?range=7d&harness=%5B%22Codex%22%5D');
      expect(reportTabHref('/work/sessions?harness=claude&machine=m1', 'overview')).toBe('/');
      // The router decides which page this is, not the spelling of its path.
      expect(destinationHref(routedPage('/work/%73essions?harness=claude'), '/work')).toBe('/work');
    });

    test('a link into the intake carries the selection in the form the page skips', () => {
      expect(destinationHref(routedPage(`/work?${selection}`), '/work/sessions')).toBe(`/work/sessions?${selection}`);
    });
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
    ['/quotas', ['Quotas'], 'Quotas · ai-usage'],
    ['/unknown', ['ai-usage'], 'ai-usage'],
    ['/campaigns-copy', ['ai-usage'], 'ai-usage'],
    // A destination without child routes does not name an address below it (a not-found page).
    ['/observatory/x', ['ai-usage'], 'ai-usage'],
    ['/sync/x', ['ai-usage'], 'ai-usage'],
    ['/sources/x', ['ai-usage'], 'ai-usage'],
    ['/delegation/x', ['ai-usage'], 'ai-usage'],
    ['/quotas/x', ['ai-usage'], 'ai-usage'],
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
    ['/%71uotas?provider=codex', '/quotas', 'Quotas · ai-usage', ['Quotas'], 'Quotas', null],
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
