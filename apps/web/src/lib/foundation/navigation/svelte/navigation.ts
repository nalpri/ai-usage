export interface NavigationIntent {
  readonly keepFocus?: boolean;
  readonly replace?: boolean;
  readonly resetScroll?: boolean;
  readonly url: string | URL;
}

export interface NavigationPort {
  readonly currentUrl: () => URL;
  /**
   * The address the page is heading to: the target of the navigation on its way when it stays on
   * this page, else the current address. `null` while a navigation on its way leaves this page.
   * A request is built on this address and skipped only when it names it.
   */
  readonly headingUrl: () => URL | null;
  readonly navigate: (intent: NavigationIntent) => Promise<void>;
  readonly traverse: (delta: number) => void;
}

type TrackedGoto<Options> = (url: string | URL, options?: Options) => Promise<void>;

/** A navigation sent through `NavigationHeading.track` that has not settled. */
export interface SentNavigation {
  readonly identity: symbol;
  /**
   * The router target when it was sent: that navigation, already on its way then, is an older one.
   * Kept as the object the router reported: a navigation is told apart by its object, never by its
   * address (see `createNavigationHeading`).
   */
  readonly routerAtSend: URL | null;
  readonly url: URL;
}

/** Where the heading keeps what it sent: reactive state in a component, a plain object elsewhere. */
export interface SentNavigationCell {
  current: SentNavigation | null;
}

export interface NavigationHeading {
  /** See `NavigationPort.headingUrl`. */
  readonly headingUrl: () => URL | null;
  /** A navigation landed (SvelteKit's `afterNavigate`): see `createNavigationHeading`. */
  readonly landed: () => void;
  /** The same `goto`, whose target is the heading address from the call until its navigation settles. */
  readonly track: <Options>(goto: TrackedGoto<Options>) => TrackedGoto<Options>;
}

/**
 * Where the page is heading. The router reports a navigation only once it has resolved its route,
 * a few microtasks after `goto` was called, so a second request made in the same task would not
 * see the first one there. This layer therefore remembers the last target it sent until that
 * navigation settles (landed, aborted or failed). Navigations are ordered by when they started,
 * never by comparing addresses: the router reports each navigation it starts (a link, a `goto`, a
 * history traversal) with a target URL object of its own, so the navigation it reported when the
 * target was sent is recognised by that object. Any other navigation it reports, other than the
 * sent target itself, started later, even when its address equals that older one (a Back to the
 * entry the older navigation was heading to), and the last navigation started is the one that
 * lands: its target wins. When a
 * navigation lands while the router does not report the remembered target, that target was
 * aborted, even if its `goto` has not settled yet: it is forgotten.
 */
export const createNavigationHeading = (source: {
  readonly currentUrl: () => URL;
  /**
   * The target of the navigation the router has on its way, or `null`: the same object for as long
   * as that navigation is on its way, a new one for each navigation started (`navigating.to.url`).
   */
  readonly navigatingUrl: () => URL | null;
  /** Holds what was sent; a reactive cell lets a rendered address follow it. */
  readonly sent?: SentNavigationCell;
  /** Whether a navigation to `url` keeps this page: another page means the page is leaving. */
  readonly staysOnPage: (url: URL) => boolean;
}): NavigationHeading => {
  const memory: SentNavigationCell = source.sent ?? { current: null };
  const target = (): URL | null => {
    const router = source.navigatingUrl();
    const sent = memory.current;
    if (sent && (router === null || router === sent.routerAtSend || router.href === sent.url.href)) {
      return sent.url;
    }
    return router;
  };
  return {
    headingUrl: () => {
      const heading = target();
      if (heading === null) {
        return new URL(source.currentUrl());
      }
      return source.staysOnPage(heading) ? new URL(heading) : null;
    },
    landed: () => {
      const sent = memory.current;
      if (sent && source.navigatingUrl()?.href !== sent.url.href) {
        memory.current = null;
      }
    },
    track: (goto) => async (url, options) => {
      const identity = Symbol('navigation');
      memory.current = {
        identity,
        routerAtSend: source.navigatingUrl(),
        url: new URL(url, source.currentUrl()),
      };
      try {
        await goto(url, options);
      } finally {
        if (memory.current?.identity === identity) {
          memory.current = null;
        }
      }
    },
  };
};

/**
 * SvelteKit 3 `goto` options plus the one SvelteKit 2 behaviour it dropped. `reset: false` keeps
 * both the scroll position and focus. `preserveScroll` keeps only the scroll position while focus
 * is still reset, as SvelteKit 2's `noScroll` alone did; the shell navigation owner consumes it and
 * disables SvelteKit's scroll handling for that navigation instead of passing it to `goto`.
 */
export interface SvelteGotoOptions {
  readonly preserveScroll?: boolean;
  readonly replace?: boolean;
  readonly reset?: boolean;
}

export const svelteGotoOptionsFor = (intent: NavigationIntent): SvelteGotoOptions => {
  const replace = intent.replace === undefined ? {} : { replace: intent.replace };
  if (intent.resetScroll === false) {
    return intent.keepFocus === true ? { ...replace, reset: false } : { ...replace, preserveScroll: true };
  }
  if (intent.keepFocus === true) {
    throw new Error('SvelteKit 3 resets focus whenever it resets scroll; keepFocus requires resetScroll: false.');
  }
  return replace;
};

export interface NavigationFailure {
  readonly cause: unknown;
  readonly intent: NavigationIntent;
}

export type ScrollDirective =
  | { readonly kind: 'framework' }
  | { readonly kind: 'preserve' }
  | { readonly kind: 'reset' }
  | { readonly kind: 'restore'; readonly x: number; readonly y: number };

export interface ScrollLifecycleEvent {
  readonly fromKey: string;
  readonly requestedReset?: boolean;
  readonly toKey: string;
  readonly type: 'enter' | 'form' | 'goto' | 'leave' | 'link' | 'popstate';
}

export interface ScrollLifecycle {
  readonly cancel: () => void;
  readonly dispose: () => void;
}

export const scrollDirectiveFor = (input: {
  readonly requestedReset?: boolean;
  readonly restoredPosition?: { readonly x: number; readonly y: number } | null;
  readonly type: 'enter' | 'form' | 'goto' | 'leave' | 'link' | 'popstate';
}): ScrollDirective => {
  if (input.type === 'popstate' && input.restoredPosition) {
    return { kind: 'restore', ...input.restoredPosition };
  }
  if (input.requestedReset === false) {
    return { kind: 'preserve' };
  }
  if (input.requestedReset === true) {
    return { kind: 'reset' };
  }
  return { kind: 'framework' };
};

export const installScrollLifecycle = (dependencies: {
  readonly afterNavigate: (listener: (event: Pick<ScrollLifecycleEvent, 'toKey'>) => void) => Disposer | undefined;
  readonly afterRender: (callback: () => void) => Disposer | undefined;
  readonly beforeNavigate: (listener: (event: ScrollLifecycleEvent) => void) => Disposer | undefined;
  readonly position: () => { readonly x: number; readonly y: number };
  readonly scrollTo: (position: { readonly x: number; readonly y: number }) => void;
}): ScrollLifecycle => {
  const positions = new Map<string, { readonly x: number; readonly y: number }>();
  let generation = 0;
  let disposed = false;
  let pending:
    | {
        readonly generation: number;
        readonly position: { x: number; y: number };
        readonly toKey: string;
      }
    | undefined;
  let cancelScheduled: Disposer | undefined;
  const cancel = (): void => {
    generation += 1;
    pending = undefined;
    cancelScheduled?.();
    cancelScheduled = undefined;
  };
  const stopBefore = dependencies.beforeNavigate((event) => {
    if (disposed) {
      return;
    }
    cancel();
    const outgoing = dependencies.position();
    positions.set(event.fromKey, outgoing);
    const restored = event.type === 'popstate' ? positions.get(event.toKey) : undefined;
    const directive = scrollDirectiveFor({
      ...(event.requestedReset === undefined ? {} : { requestedReset: event.requestedReset }),
      ...(restored === undefined ? {} : { restoredPosition: restored }),
      type: event.type,
    });
    if (directive.kind !== 'framework') {
      let position = outgoing;
      if (directive.kind === 'restore') {
        position = directive;
      } else if (directive.kind === 'reset') {
        position = { x: 0, y: 0 };
      }
      pending = {
        generation,
        position,
        toKey: event.toKey,
      };
    }
  });
  const stopAfter = dependencies.afterNavigate(({ toKey }) => {
    const task = pending;
    if (!(task && task.toKey === toKey && !disposed)) {
      return;
    }
    pending = undefined;
    let completedSynchronously = false;
    const scheduled = dependencies.afterRender(() => {
      completedSynchronously = true;
      if (!(disposed || task.generation !== generation)) {
        cancelScheduled = undefined;
        dependencies.scrollTo(task.position);
      }
    });
    cancelScheduled = completedSynchronously ? undefined : scheduled;
  });
  return {
    cancel,
    dispose: () => {
      if (!disposed) {
        disposed = true;
        cancel();
        stopBefore?.();
        stopAfter?.();
        positions.clear();
      }
    },
  };
};

export type DrawerIdentity =
  | { readonly kind: 'local'; readonly rowKey: string }
  | { readonly campaignKey: string; readonly kind: 'served'; readonly revision: string; readonly rowKey: string };

export interface DrawerIdentityState {
  readonly key: string | null;
  readonly revision: string | null;
  readonly target: DrawerIdentity | null;
}

const closedDrawerIdentity: DrawerIdentityState = { key: null, revision: null, target: null };

export const createDrawerIdentityOwner = () => {
  let state = closedDrawerIdentity;
  return {
    clear: () => {
      state = closedDrawerIdentity;
    },
    current: () => state,
    select: (next: DrawerIdentity) => {
      state = {
        key: next.rowKey,
        revision: next.kind === 'served' ? next.revision : null,
        target: next,
      };
    },
  };
};

export const drawerCommandForKey = (key: string): 'close' | 'next' | 'previous' | undefined => {
  if (key === 'Escape') {
    return 'close';
  }
  if (key === 'ArrowDown' || key === 'j') {
    return 'next';
  }
  return key === 'ArrowUp' || key === 'k' ? 'previous' : undefined;
};

export const createSvelteNavigationPort = (dependencies: {
  readonly getCurrentUrl: () => URL;
  readonly goto: (url: string | URL, options?: SvelteGotoOptions) => Promise<void>;
  /** `NavigationHeading.headingUrl` when the owner tracks one; the current address otherwise. */
  readonly headingUrl?: () => URL | null;
  readonly history: Pick<History, 'go'>;
  readonly onFailure?: (failure: NavigationFailure) => void;
}): NavigationPort => ({
  currentUrl: () => new URL(dependencies.getCurrentUrl()),
  headingUrl: dependencies.headingUrl ?? (() => new URL(dependencies.getCurrentUrl())),
  navigate: async (intent) => {
    try {
      await dependencies.goto(intent.url, svelteGotoOptionsFor(intent));
    } catch (cause) {
      dependencies.onFailure?.({ cause, intent });
      throw cause;
    }
  },
  traverse: (delta) => {
    if (Number.isInteger(delta) && delta !== 0) {
      dependencies.history.go(delta);
    }
  },
});

export interface MemoryNavigationPort extends NavigationPort {
  readonly entries: () => readonly URL[];
  readonly index: () => number;
}

export const createMemoryNavigationPort = (initialUrl: string | URL): MemoryNavigationPort => {
  const history = [new URL(initialUrl)];
  let currentIndex = 0;
  return {
    currentUrl: () => new URL(history[currentIndex] as URL),
    // Every navigation lands at once: nothing is ever on its way.
    headingUrl: () => new URL(history[currentIndex] as URL),
    entries: () => history.map((url) => new URL(url)),
    index: () => currentIndex,
    navigate: (intent) => {
      const next = new URL(intent.url, history[currentIndex]);
      if (intent.replace) {
        history[currentIndex] = next;
        return Promise.resolve();
      }
      history.splice(currentIndex + 1, history.length, next);
      currentIndex += 1;
      return Promise.resolve();
    },
    traverse: (delta) => {
      if (!Number.isInteger(delta) || delta === 0) {
        return;
      }
      const nextIndex = currentIndex + delta;
      if (nextIndex >= 0 && nextIndex < history.length) {
        currentIndex = nextIndex;
      }
    },
  };
};

import type { Disposer } from '../../subscription';
