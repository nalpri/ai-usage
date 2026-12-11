import type { RouteId } from '$app/types';
import {
  breakdownTabFor,
  type DashboardSearch,
  dashboardSearchDefaultsFor,
  dashboardSearchUrlValues,
  type PrimaryDashboardTab,
  primaryDashboardTabFor,
  validateDashboardSearch,
} from '../../foundation/dashboard/dashboard-search';
import {
  type DashboardSearchCodec,
  dashboardUrlFor,
  parseDashboardSearchUrl,
} from '../../foundation/navigation/svelte/dashboard-url';
import type { RuntimeMode } from '../../foundation/runtime-mode';
import { type SessionRoute, sessionRoutePathname } from '../sessions/detail/session-route';

export type ShellIconName =
  | 'breakdown'
  | 'campaigns'
  | 'delegation'
  | 'observatory'
  | 'overview'
  | 'sessions'
  | 'skills'
  | 'sources'
  | 'sync'
  | 'work';

export const workDestination = { href: '/work', icon: 'work', label: 'Work' } as const;

export const reportTabs = [
  { icon: 'overview', label: 'Overview', tab: 'overview' },
  { icon: 'sessions', label: 'Sessions', tab: 'sessions' },
  { icon: 'breakdown', label: 'Analysis', tab: 'breakdown' },
] as const;

export interface ShellDestination {
  readonly href: string;
  readonly icon: ShellIconName;
  readonly label: string;
}

export const shellManagementDestinations = [
  { href: '/skills', icon: 'skills', label: 'Skills' },
  { href: '/sync', icon: 'sync', label: 'Sync' },
  { href: '/sources', icon: 'sources', label: 'Sources' },
  { href: '/delegation', icon: 'delegation', label: 'Delegation' },
] as const satisfies readonly ShellDestination[];

/** The report destinations beside the three report tabs; their links keep the report filters. */
export const reportExtraDestinations = [
  { href: '/campaigns', icon: 'campaigns', label: 'Campaigns' },
  { href: '/observatory', icon: 'observatory', label: 'Observatory' },
] as const satisfies readonly ShellDestination[];

export const dashboardSearchCodec: DashboardSearchCodec<DashboardSearch> = {
  defaults: dashboardSearchDefaultsFor('date'),
  encode: dashboardSearchUrlValues,
  validate: validateDashboardSearch,
};

export const activeReportTab = (url: URL): PrimaryDashboardTab =>
  primaryDashboardTabFor(parseDashboardSearchUrl(url, dashboardSearchCodec).tab);

/**
 * The page title names the destination, not the product: three views share `/`, and a reader (or a
 * screen reader) landing on one should learn which from the `h1`, not from the navigation rail.
 */
export const reportDestinationHeading = (tab: PrimaryDashboardTab): string => {
  switch (tab) {
    case 'sessions':
      return 'Sessions';
    case 'breakdown':
      return 'Analysis';
    default:
      return 'Usage overview';
  }
};

export const reportDestinationUrl = (currentUrl: URL, tab: PrimaryDashboardTab): URL => {
  const search = parseDashboardSearchUrl(currentUrl, dashboardSearchCodec);
  const nextTab = tab === 'breakdown' ? breakdownTabFor(search.tab) : tab;
  const reportUrl = new URL(currentUrl);
  reportUrl.pathname = '/';
  return dashboardUrlFor(reportUrl, { ...search, tab: nextTab }, dashboardSearchCodec);
};

export const isManagementPath = (pathname: string): boolean =>
  shellManagementDestinations.some(({ href }) => pathname === href || pathname.startsWith(`${href}/`));

/**
 * What SvelteKit matched for the page on screen: `page` from `$app/state`, a load event's own
 * `route`, `params` and `url`, or one end of a navigation (`navigation.from`, `navigation.to`;
 * `params` is `null` there when nothing matched). The router decodes the address before it matches
 * it, so this is the only reading of the current page: a second reading of the raw pathname can
 * disagree with the page the router renders (`/skills/%67lobal` renders Skills). Addresses the app
 * builds and is going to keep their own URL readings (`isReportPathname`, `sessionRouteFor`).
 */
export interface RoutedPage {
  readonly params: { readonly campaignKey?: string | undefined; readonly rowId?: string | undefined } | null;
  readonly route: { readonly id: RouteId | null };
  readonly url: Pick<URL, 'search'>;
}

/**
 * Which destination owns the page on screen. The report owns its list and its two detail routes,
 * with the view its search selects and the panel its route opens; every other page is one rail
 * destination, or none (a not-found page).
 */
export type ShellPage =
  | { readonly kind: 'report'; readonly detail: SessionRoute | null; readonly tab: PrimaryDashboardTab }
  | { readonly kind: 'destination'; readonly breadcrumb: readonly [string, ...string[]]; readonly href: string }
  | { readonly kind: 'unowned' };

type RouteOwner =
  | { readonly kind: 'report'; readonly detail: SessionRoute['kind'] | null }
  | Extract<ShellPage, { readonly kind: 'destination' }>
  | null;

const SESSION_INTAKE_LABEL = 'Session intake';
const JOURNAL_LABEL = 'Journal';
const [campaignsDestination, observatoryDestination] = reportExtraDestinations;
const [skillsDestination, syncDestination, sourcesDestination, delegationDestination] = shellManagementDestinations;

const ownedBy = (destination: ShellDestination, section?: string): RouteOwner => ({
  breadcrumb: section === undefined ? [destination.label] : [destination.label, section],
  href: destination.href,
  kind: 'destination',
});

/** Every route SvelteKit can match, with the destination that owns it; endpoints render no page. */
const routeOwners: Readonly<Record<RouteId, RouteOwner>> = {
  '/(report)': { detail: null, kind: 'report' },
  '/(report)/campaigns/[campaignKey]': { detail: 'campaign', kind: 'report' },
  '/(report)/sessions/[rowId]': { detail: 'session', kind: 'report' },
  '/api/manual-merge/download': null,
  '/api/manual-merge/upload': null,
  '/api/source-control': null,
  '/api/source-control/command': null,
  '/campaigns': ownedBy(campaignsDestination),
  '/delegation': ownedBy(delegationDestination),
  '/observatory': ownedBy(observatoryDestination),
  '/rpc/[...rest]': null,
  '/skills': ownedBy(skillsDestination),
  '/skills/global': ownedBy(skillsDestination),
  '/skills/global/[skillName]': ownedBy(skillsDestination),
  '/skills/matrix': ownedBy(skillsDestination),
  '/skills/projects/[projectKey]': ownedBy(skillsDestination),
  '/skills/projects/[projectKey]/[skillName]': ownedBy(skillsDestination),
  '/sources': ownedBy(sourcesDestination),
  '/sync': ownedBy(syncDestination),
  '/work': ownedBy(workDestination),
  '/work/journal': ownedBy(workDestination, JOURNAL_LABEL),
  '/work/sessions': ownedBy(workDestination, SESSION_INTAKE_LABEL),
};

const routeParam = (page: RoutedPage, name: 'campaignKey' | 'rowId'): string => {
  const value = page.params?.[name];
  if (value === undefined) {
    throw new Error(`The matched route ${page.route.id} carries no ${name} parameter.`);
  }
  return value;
};

const reportDetailOf = (page: RoutedPage, detail: SessionRoute['kind'] | null): SessionRoute | null => {
  switch (detail) {
    case 'session':
      return { kind: 'session', rowId: routeParam(page, 'rowId') };
    case 'campaign':
      return { campaignKey: routeParam(page, 'campaignKey'), kind: 'campaign' };
    default:
      return null;
  }
};

export const shellPageFor = (page: RoutedPage): ShellPage => {
  const routeId = page.route.id;
  const owner = routeId === null ? null : routeOwners[routeId];
  if (owner === null) {
    return { kind: 'unowned' };
  }
  if (owner.kind === 'destination') {
    return owner;
  }
  return {
    detail: reportDetailOf(page, owner.detail),
    kind: 'report',
    tab: activeReportTab(new URL(`/${page.url.search}`, 'http://localhost')),
  };
};

/** The session or campaign panel the page on screen opens, or `null` when none is open. */
export const routedReportDetail = (page: RoutedPage): SessionRoute | null => {
  const shellPage = shellPageFor(page);
  return shellPage.kind === 'report' ? shellPage.detail : null;
};

/**
 * The address of the page on screen as the report builds on it: the typed address, with the
 * canonical path of the panel the router opened. The report's next addresses (filters, the list it
 * closes to, the neighbour it browses to) and its history rule read their targets by URL, so the
 * page they start from must name the panel the way the app's own links do.
 */
export const routedPageUrl = (page: RoutedPage & { readonly url: Pick<URL, 'href' | 'search'> }): URL => {
  const url = new URL(page.url.href);
  const detail = routedReportDetail(page);
  if (detail !== null) {
    url.pathname = sessionRoutePathname(detail);
  }
  return url;
};

export const isActiveShellDestination = (page: ShellPage, href: string): boolean =>
  page.kind === 'destination' && page.href === href;

export const isActiveReportTab = (page: ShellPage, tab: PrimaryDashboardTab): boolean =>
  page.kind === 'report' && page.tab === tab;

interface MobileDestination extends ShellDestination {
  readonly active: boolean;
  readonly preserveScroll?: boolean;
}

/**
 * Four direct destinations and one Manage disclosure, including in the isolated demo. The report
 * views are named on `reportUrl`, the address the report is heading to; the page on screen marks the
 * active one and names the pages that are not report views.
 */
export const mobileNavigationFor = (page: RoutedPage, runtimeMode: RuntimeMode, reportUrl: URL) => {
  const shellPage = shellPageFor(page);
  const primary: readonly MobileDestination[] = [
    { ...workDestination, active: isActiveShellDestination(shellPage, workDestination.href) },
    ...reportTabs.map((destination) => ({
      href: reportDestinationUrl(reportUrl, destination.tab).href,
      icon: destination.icon,
      label: destination.label,
      active: isActiveReportTab(shellPage, destination.tab),
      preserveScroll: true,
    })),
  ];
  const overflow: readonly MobileDestination[] = [
    ...reportExtraDestinations.map((destination) => ({
      ...destination,
      href: `${destination.href}${page.url.search}`,
      active: isActiveShellDestination(shellPage, destination.href),
    })),
    ...(runtimeMode === 'demo'
      ? []
      : shellManagementDestinations.map((destination) => ({
          ...destination,
          active: isActiveShellDestination(shellPage, destination.href),
        }))),
  ];
  return { primary, overflow, manageActive: overflow.some((destination) => destination.active) };
};

/** Where the reader is: the breadcrumb segments after the product name, and the browser tab title. */
export interface ShellLocation {
  readonly breadcrumb: readonly string[];
  readonly documentTitle: string;
}

export const PRODUCT_NAME = 'ai-usage';

const locationOf = (...breadcrumb: readonly [string, ...string[]]): ShellLocation => ({
  breadcrumb,
  documentTitle: `${breadcrumb.at(-1)} · ${PRODUCT_NAME}`,
});

const reportLocationOf = (detail: SessionRoute | null, tab: PrimaryDashboardTab): ShellLocation => {
  if (detail !== null) {
    return detail.kind === 'session' ? locationOf('Sessions', 'Session') : locationOf('Campaigns', 'Campaign');
  }
  return locationOf(reportTabs.find((destination) => destination.tab === tab)?.label ?? reportTabs[0].label);
};

/**
 * One name per destination: the breadcrumb and the tab title use the navigation label, so the rail,
 * the header and the browser tab agree (the `h1` keeps `reportDestinationHeading`). A page no
 * destination owns (a not-found page) is named by the product alone, never by a generic placeholder.
 */
export const shellLocationFor = (page: RoutedPage): ShellLocation => {
  const shellPage = shellPageFor(page);
  switch (shellPage.kind) {
    case 'report':
      return reportLocationOf(shellPage.detail, shellPage.tab);
    case 'destination':
      return locationOf(...shellPage.breadcrumb);
    default:
      return { breadcrumb: [PRODUCT_NAME], documentTitle: PRODUCT_NAME };
  }
};

export const errorDocumentTitle = (status: number): string =>
  `${status === 404 ? 'Not found' : 'Error'} · ${PRODUCT_NAME}`;

export const navigationTypeForScroll = (type: string): 'enter' | 'form' | 'goto' | 'leave' | 'link' | 'popstate' => {
  if (type === 'enter' || type === 'form' || type === 'goto' || type === 'leave' || type === 'popstate') {
    return type;
  }
  return 'link';
};

/** One end of a SvelteKit navigation: the address and the router's match of it. */
export type NavigationEnd = RoutedPage & { readonly url: URL };

/**
 * The report index and its session/campaign detail routes share one mounted
 * table, so moving between them keeps the reader's scroll position. Each end is
 * the page the router matched; an end with no match (a not-found address) or no
 * end at all (leaving the app) is not the report.
 */
export const shouldPreserveReportScroll = (from: NavigationEnd | null, to: NavigationEnd | null): boolean =>
  from !== null && to !== null && shellPageFor(from).kind === 'report' && shellPageFor(to).kind === 'report';

export interface HistoryEntryState {
  readonly aiUsageNavigationKey?: string;
}

export const ensureHistoryEntryKey = <State extends object>(
  state: State & HistoryEntryState,
  createKey: () => string,
): {
  readonly key: string;
  readonly state: (State & HistoryEntryState) | (State & { readonly aiUsageNavigationKey: string });
} => {
  if (state.aiUsageNavigationKey) {
    return { key: state.aiUsageNavigationKey, state };
  }
  const key = createKey();
  return { key, state: { ...state, aiUsageNavigationKey: key } };
};
