import { describe, expect, test } from 'bun:test';
import {
  activeReportTab,
  ensureHistoryEntryKey,
  errorDocumentTitle,
  isActiveManagementDestination,
  isManagementPath,
  mobileNavigationFor,
  navigationTypeForScroll,
  reportDestinationHeading,
  reportDestinationUrl,
  reportExtraDestinations,
  shellLocationFor,
  shellManagementDestinations,
  shouldPreserveReportScroll,
  workDestination,
} from './navigation';

describe('Svelte application shell navigation', () => {
  test.each(['live', 'e2e', 'demo'] as const)(
    'keeps five mobile slots and Campaigns in overflow in %s mode',
    (mode) => {
      const navigation = mobileNavigationFor(new URL('http://localhost/work'), mode);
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
    const navigation = mobileNavigationFor(new URL('http://localhost/work/sessions'), 'live');
    expect(navigation.primary.filter(({ active }) => active).map(({ label }) => label)).toEqual(['Work']);
  });

  test('hides business management destinations in demo while retaining Campaigns and Observatory access', () => {
    const url = new URL('http://localhost/campaigns?range=all&machine=%5B%22demo%22%5D');
    const demo = mobileNavigationFor(url, 'demo');
    expect(demo.overflow.map(({ label }) => label)).toEqual(['Campaigns', 'Observatory']);
    expect(demo.overflow[0]?.href).toBe(`/campaigns${url.search}`);
    expect(demo.manageActive).toBe(true);
    expect(mobileNavigationFor(url, 'live').overflow.map(({ label }) => label)).toEqual([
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
    expect(mobileNavigationFor(new URL('http://localhost/delegation?section=rules'), 'live').manageActive).toBe(true);
    expect(mobileNavigationFor(new URL('http://localhost/delegation'), 'demo').manageActive).toBe(false);
  });

  test('preserves report filters and identifies the active direct or overflow destination', () => {
    const url = new URL('http://localhost/campaigns?tab=projects&range=all&foreign=kept');
    const navigation = mobileNavigationFor(url, 'live');
    expect(navigation.primary.some(({ active }) => active)).toBe(false);
    expect(navigation.manageActive).toBe(true);
    expect(navigation.primary.find(({ label }) => label === 'Analysis')?.href).toBe(
      reportDestinationUrl(url, 'breakdown').href,
    );
    expect(mobileNavigationFor(new URL('http://localhost/sources'), 'live').manageActive).toBe(true);
    expect(mobileNavigationFor(new URL('http://localhost/skills/project'), 'live').manageActive).toBe(true);
    expect(mobileNavigationFor(new URL('http://localhost/sources'), 'demo').manageActive).toBe(false);
    expect(mobileNavigationFor(new URL('http://localhost/campaigns-copy'), 'live').manageActive).toBe(false);
    const reportDetail = mobileNavigationFor(new URL('http://localhost/campaigns/id?tab=sessions'), 'live');
    expect(reportDetail.primary.filter(({ active }) => active).map(({ label }) => label)).toEqual(['Sessions']);
    expect(reportDetail.manageActive).toBe(false);
  });
  test('publishes Work without changing report or management identities', () => {
    expect(workDestination).toEqual({ href: '/work', icon: 'work', label: 'Work' });
    expect(isManagementPath('/work')).toBe(false);
    expect(shouldPreserveReportScroll(new URL('http://localhost/work'), new URL('http://localhost/'))).toBe(false);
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
    expect(isActiveManagementDestination('/sync/history', '/sync')).toBe(true);
    expect(isActiveManagementDestination('/synchronize', '/sync')).toBe(false);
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
  const locationFor = (path: string) => shellLocationFor(new URL(path, 'http://localhost'));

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
    // The router decodes percent-escapes (all but `%25`) before it matches a route, so the shell
    // names the decoded address too.
    ['/skills/%67lobal', ['Skills'], 'Skills · ai-usage'],
    ['/skills/%6Datrix', ['Skills'], 'Skills · ai-usage'],
    ['/%6Fbservatory', ['Observatory'], 'Observatory · ai-usage'],
    ['/%73essions/abc', ['Sessions', 'Session'], 'Session · ai-usage'],
    ['/w%6Frk/sessions', ['Work', 'Session intake'], 'Session intake · ai-usage'],
    // An encoded slash stays inside its segment, as the router's `[skillName]` parameter reads it.
    ['/skills/global/a%2Fb', ['Skills'], 'Skills · ai-usage'],
    ['/skills/projects/key/a%2Fb', ['Skills'], 'Skills · ai-usage'],
    ['/skills/global%2Fx', ['ai-usage'], 'ai-usage'],
    // `%25` is the one escape the router keeps, so it decodes to no destination.
    ['/skills/%2567lobal', ['ai-usage'], 'ai-usage'],
    // A malformed escape is a page the router does not match.
    ['/skills/%E0%A4%A', ['ai-usage'], 'ai-usage'],
    ['/%E0%A4%A', ['ai-usage'], 'ai-usage'],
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
    const overflow = mobileNavigationFor(new URL('http://localhost/observatory?range=all'), 'live').overflow;
    const observatory = overflow.find(({ label }) => label === 'Observatory');
    expect(observatory).toMatchObject({ active: true, href: '/observatory?range=all', icon: 'observatory' });
  });
});
