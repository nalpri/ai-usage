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
import { isReportPathname, sessionRouteFor } from '../sessions/detail/session-route';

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

export const isActiveManagementDestination = (pathname: string, href: string): boolean =>
  pathname === href || pathname.startsWith(`${href}/`);

interface MobileDestination extends ShellDestination {
  readonly active: boolean;
  readonly preserveScroll?: boolean;
}

/** Four direct destinations and one Manage disclosure, including in the isolated demo. */
export const mobileNavigationFor = (url: URL, runtimeMode: RuntimeMode) => {
  const primary: readonly MobileDestination[] = [
    { ...workDestination, active: isActiveManagementDestination(url.pathname, workDestination.href) },
    ...reportTabs.map((destination) => ({
      href: reportDestinationUrl(url, destination.tab).href,
      icon: destination.icon,
      label: destination.label,
      active: isReportPathname(url.pathname) && activeReportTab(url) === destination.tab,
      preserveScroll: true,
    })),
  ];
  const overflow: readonly MobileDestination[] = [
    ...reportExtraDestinations.map((destination) => ({
      ...destination,
      href: `${destination.href}${url.search}`,
      active: url.pathname === destination.href,
    })),
    ...(runtimeMode === 'demo'
      ? []
      : shellManagementDestinations.map((destination) => ({
          ...destination,
          active: isActiveManagementDestination(url.pathname, destination.href),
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
const SESSION_INTAKE_LABEL = 'Session intake';
const SKILLS_HREF = '/skills';
// The route shapes under `src/routes/skills`; any other address below Skills is a not-found page.
const SKILLS_ROUTE = /^\/skills(?:\/(?:matrix|global(?:\/[^/]+)?|projects\/[^/]+(?:\/[^/]+)?))?$/;

const locationOf = (...breadcrumb: readonly [string, ...string[]]): ShellLocation => ({
  breadcrumb,
  documentTitle: `${breadcrumb.at(-1)} · ${PRODUCT_NAME}`,
});

const PRODUCT_LOCATION: ShellLocation = { breadcrumb: [PRODUCT_NAME], documentTitle: PRODUCT_NAME };

/**
 * The pathname in the form the router matches routes against. SvelteKit decodes every
 * percent-escape except `%25` before it matches (`decode_pathname`, shared by its server and client
 * routers; this app defines no `reroute` hook), so `/skills/%67lobal` renders the global Skills page,
 * and `%2F` stays inside its segment. A malformed escape is null: the router matches no route for it.
 */
const routedPathname = (pathname: string): string | null => {
  try {
    return pathname.split('%25').map(decodeURI).join('%25');
  } catch {
    return null;
  }
};

/**
 * One name per destination: the breadcrumb and the tab title use the navigation label, so the rail,
 * the header and the browser tab agree (the `h1` keeps `reportDestinationHeading`). The address is
 * read as the router matched it. An address no destination owns is named by the product alone,
 * never by a generic placeholder.
 */
export const shellLocationFor = (url: Pick<URL, 'pathname' | 'search'>): ShellLocation => {
  const pathname = routedPathname(url.pathname);
  if (pathname === null) {
    return PRODUCT_LOCATION;
  }
  if (pathname === '/') {
    const tab = activeReportTab(new URL(`/${url.search}`, 'http://localhost'));
    return locationOf(reportTabs.find((destination) => destination.tab === tab)?.label ?? reportTabs[0].label);
  }
  const detail = sessionRouteFor(pathname);
  if (detail !== null) {
    return detail.kind === 'session' ? locationOf('Sessions', 'Session') : locationOf('Campaigns', 'Campaign');
  }
  if (pathname === workDestination.href) {
    return locationOf(workDestination.label);
  }
  if (pathname === `${workDestination.href}/sessions`) {
    return locationOf(workDestination.label, SESSION_INTAKE_LABEL);
  }
  // Only Skills has child routes, and only its route shapes take its name; any other address below a
  // destination is a not-found page and must not take that destination's name.
  const owner = [...reportExtraDestinations, ...shellManagementDestinations].find(({ href }) =>
    href === SKILLS_HREF ? SKILLS_ROUTE.test(pathname) : pathname === href,
  );
  return owner === undefined ? PRODUCT_LOCATION : locationOf(owner.label);
};

export const errorDocumentTitle = (status: number): string =>
  `${status === 404 ? 'Not found' : 'Error'} · ${PRODUCT_NAME}`;

export const navigationTypeForScroll = (type: string): 'enter' | 'form' | 'goto' | 'leave' | 'link' | 'popstate' => {
  if (type === 'enter' || type === 'form' || type === 'goto' || type === 'leave' || type === 'popstate') {
    return type;
  }
  return 'link';
};

/**
 * The report index and its session/campaign detail routes share one mounted
 * table, so moving between them keeps the reader's scroll position.
 */
export const shouldPreserveReportScroll = (from: URL | null, to: URL | null): boolean =>
  from !== null && to !== null && isReportPathname(from.pathname) && isReportPathname(to.pathname);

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
