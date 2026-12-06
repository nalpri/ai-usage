import { afterEach, describe, expect, test } from 'bun:test';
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
  from: { url: new URL(from) },
  to: { url: new URL(to) },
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
