import {
  isManagementPath,
  type NavigationEnd,
  type ShellPage,
  shellManagementDestinations,
  shellPageFor,
} from './navigation';

/**
 * Where each end of a navigation is: the page the router matched (`navigation.from` is the page on
 * screen). An end the router did not match (a not-found address) has only its address, read as a
 * non-report address: by its path, as a destination prefix or as a page of its own.
 */
type NavigationPlace = { readonly kind: 'address'; readonly pathname: string } | ShellPage;

const placeOf = (end: NavigationEnd): NavigationPlace =>
  end.route.id === null ? { kind: 'address', pathname: end.url.pathname } : shellPageFor(end);

const pathSection = (pathname: string): string | undefined =>
  shellManagementDestinations.find(({ href }) => pathname === href || pathname.startsWith(`${href}/`))?.href;

/** The management destination whose layout owns the place, if any. */
const managementSection = (place: NavigationPlace): string | undefined => {
  switch (place.kind) {
    case 'address':
      return pathSection(place.pathname);
    case 'destination':
      return isManagementPath(place.href) ? place.href : undefined;
    default:
      return undefined;
  }
};

/** Two places are one page when the router matched the same route with the same parameters. */
const placeIdentity = (end: NavigationEnd): string =>
  end.route.id === null ? `address ${end.url.pathname}` : `route ${end.route.id} ${JSON.stringify(end.params ?? {})}`;

export const shouldTransitionNavigation = (
  from: NavigationEnd | null,
  to: NavigationEnd | null,
  reducedMotion: boolean,
): boolean => {
  if (reducedMotion || from === null || to === null) {
    return false;
  }
  const fromPlace = placeOf(from);
  const toPlace = placeOf(to);
  if (fromPlace.kind === 'report' && toPlace.kind === 'report') {
    return fromPlace.tab !== toPlace.tab;
  }
  // The Skills layout owns the worktable/header; all its child routes select panels over it.
  const section = managementSection(fromPlace);
  if (section !== undefined && section === managementSection(toPlace)) {
    return false;
  }
  return placeIdentity(from) !== placeIdentity(to);
};

const LAST_INDEX = 5 + shellManagementDestinations.length;

const pathIndex = (pathname: string): number => {
  if (pathname === '/work' || pathname.startsWith('/work/')) {
    return 0;
  }
  if (pathname === '/campaigns') {
    return 4;
  }
  const managementIndex = shellManagementDestinations.findIndex(
    ({ href }) => pathname === href || pathname.startsWith(`${href}/`),
  );
  return managementIndex === -1 ? LAST_INDEX : 5 + managementIndex;
};

const destinationIndex = (end: NavigationEnd): number => {
  const place = placeOf(end);
  switch (place.kind) {
    case 'report':
      return { overview: 1, sessions: 2, breakdown: 3 }[place.tab];
    case 'address':
      return pathIndex(place.pathname);
    case 'destination':
      return pathIndex(place.href);
    default:
      return LAST_INDEX;
  }
};

export const transitionDirection = (
  from: NavigationEnd,
  to: NavigationEnd,
  historyDelta?: number,
): 'forwards' | 'backwards' =>
  (historyDelta === undefined ? destinationIndex(to) - destinationIndex(from) : historyDelta) < 0
    ? 'backwards'
    : 'forwards';

const PRELOAD_DATA_ATTRIBUTE = 'data-sveltekit-preload-data';
const HELD_PRELOAD_DATA = 'false';

export interface PreloadDataHost {
  readonly getAttribute: (name: string) => string | null;
  readonly removeAttribute: (name: string) => void;
  readonly setAttribute: (name: string, value: string) => void;
}

/**
 * SvelteKit's hover preload is a 20 ms timer armed when the pointer enters a link. A click inside
 * those 20 ms preloads on mousedown and navigates; SvelteKit then forgets which link it preloaded
 * before it awaits `onNavigate`, and records the new page only afterwards. A timer that fires in
 * that gap preloads the destination again: a second route-data request for one click. A view
 * transition opens the gap, because its update runs only once the browser has captured the old
 * view. SvelteKit reads the preload option when a preload starts, so holding it off on the links
 * to the destination for as long as a transition defers a navigation closes the gap.
 */
export const createPreloadHold = (host: PreloadDataHost): ((settled: Promise<unknown>) => void) => {
  let holds = 0;
  let original: string | null = null;
  const release = (): void => {
    holds -= 1;
    if (holds > 0) {
      return;
    }
    if (original === null) {
      host.removeAttribute(PRELOAD_DATA_ATTRIBUTE);
    } else {
      host.setAttribute(PRELOAD_DATA_ATTRIBUTE, original);
    }
  };
  return (settled) => {
    if (holds === 0) {
      original = host.getAttribute(PRELOAD_DATA_ATTRIBUTE);
      host.setAttribute(PRELOAD_DATA_ATTRIBUTE, HELD_PRELOAD_DATA);
    }
    holds += 1;
    settled.then(release, release);
  };
};

/** One hold per link, so overlapping navigations to one destination share its count. */
const linkPreloadHolds = new WeakMap<PreloadDataHost, (settled: Promise<unknown>) => void>();

const pageKey = (url: URL): string => `${url.origin}${url.pathname}${url.search}`;

/**
 * Only the links to the destination are held. SvelteKit decides whether to arm hover preloading
 * once, when the pointer enters a link, and does not revisit that decision; a document-wide hold
 * would leave a link entered during the transition without hover preloading after it. Links to
 * the destination lose nothing: once the navigation commits, SvelteKit skips preloading the page
 * it is on.
 */
const holdDestinationPreloads = (destination: URL, settled: Promise<unknown>): void => {
  const key = pageKey(destination);
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    // An SVG link exposes an animated href object, not a resolved URL string.
    if (typeof link.href !== 'string' || !URL.canParse(link.href) || pageKey(new URL(link.href)) !== key) {
      continue;
    }
    let hold = linkPreloadHolds.get(link);
    if (!hold) {
      hold = createPreloadHold(link);
      linkPreloadHolds.set(link, hold);
    }
    hold(settled);
  }
};

/** Navigation remains authoritative: animation failure must never strand an update. */
export const transitionNavigation = (navigation: {
  complete: Promise<void>;
  from: NavigationEnd | null;
  to: NavigationEnd | null;
  type: string;
  delta?: number;
}): Promise<void> | undefined => {
  if (
    typeof document.startViewTransition !== 'function' ||
    !shouldTransitionNavigation(
      navigation.from,
      navigation.to,
      matchMedia('(prefers-reduced-motion: reduce)').matches,
    ) ||
    !navigation.from ||
    !navigation.to
  ) {
    return;
  }
  const direction = transitionDirection(
    navigation.from,
    navigation.to,
    navigation.type === 'popstate' ? navigation.delta : undefined,
  );
  holdDestinationPreloads(navigation.to.url, navigation.complete);
  return new Promise<void>((resolve) => {
    let transition: ViewTransition | undefined;
    // Observe immediately, even if the browser defers invoking update (e.g. supersession).
    // SvelteKit reports navigation errors; the decorative snapshot should just be skipped.
    const settledNavigation = navigation.complete.catch(() => {
      transition?.skipTransition();
    });
    const update = async (): Promise<void> => {
      resolve();
      await settledNavigation;
    };
    try {
      transition =
        'ViewTransition' in window && 'types' in ViewTransition.prototype
          ? document.startViewTransition({ update, types: [direction] })
          : document.startViewTransition(update);
      // Cancellation/supersession is normal; SvelteKit owns navigation error reporting.
      transition.updateCallbackDone.catch(() => {
        resolve();
      });
      transition.finished.catch(() => {
        resolve();
      });
      transition.ready.catch(() => {
        resolve();
      });
    } catch {
      resolve();
    }
  });
};
