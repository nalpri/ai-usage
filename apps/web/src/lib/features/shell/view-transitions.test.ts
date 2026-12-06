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

const installTransitionBrowser = (body: PreloadDataHost, reducedMotion: boolean): { readonly updates: number } => {
  const calls = { updates: 0 };
  const never = new Promise<void>(() => undefined);
  installBrowser({
    document: {
      body,
      startViewTransition: (update: () => Promise<void>) => {
        calls.updates += 1;
        // The browser runs the update only after it has captured the old view, in a later task.
        setTimeout(update, 0);
        return { finished: never, ready: never, updateCallbackDone: never };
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
  test('hold data preloads off while a transition defers the commit, until the navigation completes', async () => {
    const body = fakeHost('hover');
    installTransitionBrowser(body, false);
    const complete = Promise.withResolvers<void>();

    const deferred = transitionNavigation(navigationBetween('http://local/sync', 'http://local/', complete.promise));
    expect(deferred).toBeInstanceOf(Promise);
    expect(body.value()).toBe('false');

    await deferred;
    expect(body.value()).toBe('false');

    complete.resolve();
    await settle();
    expect(body.value()).toBe('hover');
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
