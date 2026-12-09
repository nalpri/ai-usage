import { afterEach, describe, expect, test } from 'bun:test';
import { routedPage } from './kit-router.fixture';
import { createPreloadHold, type PreloadDataHost, transitionNavigation } from './view-transitions';

const PRELOAD_DATA = 'data-sveltekit-preload-data';

const fakeHost = (initial: string | null): PreloadDataHost & { readonly value: () => string | null } => {
  let value = initial;
  return {
    getAttribute: (name) => (name === PRELOAD_DATA ? value : null),
    removeAttribute: (name) => {
      if (name === PRELOAD_DATA) {
        value = null;
      }
    },
    setAttribute: (name, next) => {
      if (name === PRELOAD_DATA) {
        value = next;
      }
    },
    value: () => value,
  };
};

const settle = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('preload hold', () => {
  test('holds data preloads off until the navigation settles, then restores the document choice', async () => {
    const host = fakeHost('hover');
    const navigation = Promise.withResolvers<void>();

    createPreloadHold(host)(navigation.promise);
    expect(host.value()).toBe('false');

    navigation.resolve();
    await settle();
    expect(host.value()).toBe('hover');
  });

  test('restores the document choice after a navigation that fails or is superseded', async () => {
    const host = fakeHost('hover');
    const navigation = Promise.withResolvers<void>();

    createPreloadHold(host)(navigation.promise);
    navigation.reject(new Error('navigation aborted'));
    await settle();

    expect(host.value()).toBe('hover');
  });

  test('keeps the hold through overlapping navigations and restores the original only after the last', async () => {
    const host = fakeHost('hover');
    const hold = createPreloadHold(host);
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();

    hold(first.promise);
    hold(second.promise);
    first.reject(new Error('navigation aborted'));
    await settle();
    expect(host.value()).toBe('false');

    second.resolve();
    await settle();
    expect(host.value()).toBe('hover');
  });

  test('removes the hold again when the document declared no preload choice', async () => {
    const host = fakeHost(null);
    const navigation = Promise.withResolvers<void>();

    createPreloadHold(host)(navigation.promise);
    expect(host.value()).toBe('false');
    navigation.resolve();
    await settle();

    expect(host.value()).toBeNull();
  });
});

interface BrowserGlobals {
  readonly document: unknown;
  readonly matchMedia: unknown;
  readonly window: unknown;
}

const installedGlobals: (keyof BrowserGlobals)[] = [];

const installBrowser = (globals: BrowserGlobals): void => {
  for (const [name, value] of Object.entries(globals) as [keyof BrowserGlobals, unknown][]) {
    Object.defineProperty(globalThis, name, { configurable: true, value, writable: true });
    installedGlobals.push(name);
  }
};

afterEach(() => {
  for (const name of installedGlobals.splice(0)) {
    Reflect.deleteProperty(globalThis, name);
  }
});

type FakeAnchor = ReturnType<typeof fakeHost> & { readonly href: string };

const fakeAnchor = (href: string, initial: string | null = null): FakeAnchor => ({
  ...fakeHost(initial),
  href,
});

/**
 * The option SvelteKit resolves for a link: the nearest declaration, from the link up to the body.
 * It reads it both when the pointer enters a link (to decide whether to arm hover preloading at all)
 * and when a preload starts.
 */
const resolvedPreloadData = (anchor: FakeAnchor, body: ReturnType<typeof fakeHost>): string | null =>
  anchor.value() ?? body.value();

const installTransitionBrowser = (
  body: PreloadDataHost,
  reducedMotion: boolean,
  anchors: readonly FakeAnchor[] = [],
): { readonly updates: number } => {
  const calls = { updates: 0 };
  const never = new Promise<void>(() => undefined);
  installBrowser({
    document: {
      body,
      querySelectorAll: (selector: string) => (selector === 'a[href]' ? anchors : []),
      startViewTransition: (update: () => Promise<void>) => {
        calls.updates += 1;
        // The browser runs the update only after it has captured the old view, in a later task.
        setTimeout(update, 0);
        return { finished: never, ready: never, skipTransition: () => undefined, updateCallbackDone: never };
      },
    },
    matchMedia: () => ({ matches: reducedMotion }),
    window: {},
  });
  return calls;
};

const navigationBetween = (from: string, to: string, complete: Promise<void>) => ({
  complete,
  from: routedPage(from),
  to: routedPage(to),
  type: 'link',
});

describe('navigation view transitions', () => {
  test('hold data preloads off on links to the destination while a transition defers the commit', async () => {
    const body = fakeHost('hover');
    const destination = fakeAnchor('http://local/');
    const destinationWithHash = fakeAnchor('http://local/#top');
    const other = fakeAnchor('http://local/skills');
    const otherWithChoice = fakeAnchor('http://local/sessions', 'tap');
    const anchors = [destination, destinationWithHash, other, otherWithChoice];
    installTransitionBrowser(body, false, anchors);
    const complete = Promise.withResolvers<void>();

    const deferred = transitionNavigation(navigationBetween('http://local/sync', 'http://local/', complete.promise));
    expect(deferred).toBeInstanceOf(Promise);
    expect(resolvedPreloadData(destination, body)).toBe('false');
    expect(resolvedPreloadData(destinationWithHash, body)).toBe('false');
    // A link the pointer enters during the hold must still arm hover preloading: SvelteKit decides
    // that once, on entry, and does not revisit it when the hold ends.
    expect(resolvedPreloadData(other, body)).toBe('hover');
    expect(resolvedPreloadData(otherWithChoice, body)).toBe('tap');

    await deferred;
    expect(resolvedPreloadData(destination, body)).toBe('false');

    complete.resolve();
    await settle();
    expect(anchors.map((anchor) => anchor.value())).toEqual([null, null, null, 'tap']);
    expect(body.value()).toBe('hover');
  });

  test('keep a destination link held until the last overlapping navigation to it settles', async () => {
    const body = fakeHost('hover');
    const destination = fakeAnchor('http://local/');
    installTransitionBrowser(body, false, [destination]);
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();

    await transitionNavigation(navigationBetween('http://local/sync', 'http://local/', first.promise));
    await transitionNavigation(navigationBetween('http://local/skills', 'http://local/', second.promise));
    first.reject(new Error('navigation superseded'));
    await settle();
    expect(destination.value()).toBe('false');

    second.resolve();
    await settle();
    expect(destination.value()).toBeNull();
  });

  test('leave preloads alone when no transition defers the navigation', () => {
    const body = fakeHost('hover');
    const calls = installTransitionBrowser(body, true);

    const deferred = transitionNavigation(
      navigationBetween('http://local/sync', 'http://local/', Promise.withResolvers<void>().promise),
    );

    expect(deferred).toBeUndefined();
    expect(calls.updates).toBe(0);
    expect(body.value()).toBe('hover');
  });
});

/**
 * A navigation as SvelteKit hands it to `onNavigate`: each end carries the router's match of its
 * address. `from` is the page on screen; `to` is where the router is going, matched the same way.
 */
const routedNavigation = (from: string, to: string | null, delta?: number) => ({
  complete: Promise.withResolvers<void>().promise,
  from: routedPage(from),
  to: to === null ? null : routedPage(to),
  type: delta === undefined ? 'link' : 'popstate',
  ...(delta === undefined ? {} : { delta }),
});

/** What `onNavigate` would start for a navigation: no transition, or one with its direction. */
const startedTransition = (navigation: ReturnType<typeof routedNavigation>): 'none' | 'forwards' | 'backwards' => {
  const started: string[][] = [];
  const never = new Promise<void>(() => undefined);
  class FakeViewTransition {
    get types(): unknown {
      return undefined;
    }
  }
  installBrowser({
    document: {
      body: fakeHost(null),
      querySelectorAll: () => [],
      startViewTransition: ({ types: transitionTypes }: { readonly types: string[] }) => {
        started.push(transitionTypes);
        return { finished: never, ready: never, skipTransition: () => undefined, updateCallbackDone: never };
      },
    },
    matchMedia: () => ({ matches: false }),
    window: { ViewTransition: FakeViewTransition },
  });
  Object.defineProperty(globalThis, 'ViewTransition', { configurable: true, value: FakeViewTransition });
  let deferred: Promise<void> | undefined;
  try {
    deferred = transitionNavigation(navigation);
  } finally {
    Reflect.deleteProperty(globalThis, 'ViewTransition');
  }
  const [types] = started;
  if ((deferred === undefined) !== (types === undefined)) {
    throw new Error('A started transition must defer the navigation, and only a started one may.');
  }
  return types === undefined ? 'none' : (types[0] as 'forwards' | 'backwards');
};

describe('view transitions follow the page the router matched at each end', () => {
  const encodedDetail = '/%73essions/abc?tab=sessions';
  const canonicalDetail = '/sessions/abc?tab=sessions';
  const reportMoves = [
    ['closes the panel', '/?tab=sessions'],
    ['browses to the next session', '/sessions/def?tab=sessions'],
    ['changes a filter', '/sessions/abc?tab=sessions&range=7d'],
  ] as const;

  test.each(reportMoves)('a report move that %s plays no cross-destination transition', (_move, to) => {
    expect(startedTransition(routedNavigation(canonicalDetail, to))).toBe('none');
    expect(startedTransition(routedNavigation(encodedDetail, to))).toBe('none');
  });

  test.each(reportMoves)('a report move that %s keeps the direction of the canonical address', (_move, to) => {
    // A tab change makes the report move a transition, so its direction is observable.
    const toAnalysis = to.replace('tab=sessions', 'tab=models');
    expect(startedTransition(routedNavigation(canonicalDetail, toAnalysis))).toBe('forwards');
    expect(startedTransition(routedNavigation(encodedDetail, toAnalysis))).toBe('forwards');
    const toOverview = to.replace('tab=sessions', 'tab=overview');
    expect(startedTransition(routedNavigation(canonicalDetail, toOverview))).toBe('backwards');
    expect(startedTransition(routedNavigation(encodedDetail, toOverview))).toBe('backwards');
  });

  test('going back to a typed address with an encoded letter stays on the mounted report', () => {
    expect(startedTransition(routedNavigation('/sessions/def?tab=sessions', encodedDetail, -1))).toBe('none');
    expect(startedTransition(routedNavigation('/sessions/def?tab=sessions', canonicalDetail, -1))).toBe('none');
  });

  test('a destination typed with an encoded letter is ordered and compared like its canonical form', () => {
    expect(startedTransition(routedNavigation('/work/sessions', '/'))).toBe('forwards');
    expect(startedTransition(routedNavigation('/w%6Frk/sessions', '/'))).toBe('forwards');
    expect(startedTransition(routedNavigation('/observatory', '/observatory?range=7d'))).toBe('none');
    expect(startedTransition(routedNavigation('/%6Fbservatory', '/observatory?range=7d'))).toBe('none');
    expect(startedTransition(routedNavigation('/skills/global', '/skills/matrix'))).toBe('none');
    expect(startedTransition(routedNavigation('/skills/%67lobal', '/skills/matrix'))).toBe('none');
  });

  test('ends with no match keep the reading of a non-report address', () => {
    // Leaving the app: no target, no transition.
    expect(startedTransition(routedNavigation(canonicalDetail, null))).toBe('none');
    // A not-found address: the address is all there is, and it is never the report.
    expect(startedTransition(routedNavigation('/skills/a/b/c/d', '/skills'))).toBe('none');
    expect(startedTransition(routedNavigation('/sync/x', '/'))).toBe('backwards');
    expect(startedTransition(routedNavigation(canonicalDetail, '/sessions/%E0%A4%A'))).toBe('forwards');
    expect(startedTransition(routedNavigation('/work/x', '/campaigns'))).toBe('forwards');
  });
});
