import { describe, expect, test } from 'bun:test';
import {
  createDrawerIdentityOwner,
  createMemoryNavigationPort,
  createNavigationHeading,
  createSvelteNavigationPort,
  drawerCommandForKey,
  installScrollLifecycle,
  type ScrollLifecycleEvent,
  type SentNavigation,
  scrollDirectiveFor,
  svelteGotoOptionsFor,
} from './navigation';

const scrollFixture = () => {
  let before: ((event: ScrollLifecycleEvent) => void) | undefined;
  let after: ((event: Pick<ScrollLifecycleEvent, 'toKey'>) => void) | undefined;
  let scheduled: (() => void) | undefined;
  let position = { x: 0, y: 0 };
  const applied: { x: number; y: number }[] = [];
  let cancelled = 0;
  let disposed = 0;
  const lifecycle = installScrollLifecycle({
    afterNavigate: (listener) => {
      after = listener;
      return () => {
        after = undefined;
        disposed += 1;
      };
    },
    afterRender: (callback) => {
      scheduled = callback;
      return () => {
        scheduled = undefined;
        cancelled += 1;
      };
    },
    beforeNavigate: (listener) => {
      before = listener;
      return () => {
        before = undefined;
        disposed += 1;
      };
    },
    position: () => position,
    scrollTo: (next) => applied.push(next),
  });
  return {
    after: (toKey: string) => after?.({ toKey }),
    applied,
    before: (event: ScrollLifecycleEvent) => before?.(event),
    cancelled: () => cancelled,
    disposed: () => disposed,
    flush: () => {
      const callback = scheduled;
      scheduled = undefined;
      callback?.();
    },
    lifecycle,
    setPosition: (next: { x: number; y: number }) => {
      position = next;
    },
  };
};

describe('navigation and scroll adapters', () => {
  test('[url:history.replace-push-back-forward] maps goto options and numeric traversal exactly', async () => {
    const calls: unknown[] = [];
    const deltas: number[] = [];
    const port = createSvelteNavigationPort({
      getCurrentUrl: () => new URL('http://local/current'),
      goto: (...call) => {
        calls.push(call);
        return Promise.resolve();
      },
      history: {
        go: (delta) => {
          if (delta !== undefined) {
            deltas.push(delta);
          }
        },
      },
    });
    await port.navigate({ keepFocus: true, replace: true, resetScroll: false, url: '/next' });
    port.traverse(-1);
    port.traverse(1);
    port.traverse(0);
    expect(calls).toEqual([['/next', { replace: true, reset: false }]]);
    expect(deltas).toEqual([-1, 1]);
  });

  test('[url:history.replace-push-back-forward] maps SvelteKit 2 focus and scroll intents onto SvelteKit 3 goto', () => {
    expect(svelteGotoOptionsFor({ keepFocus: true, resetScroll: false, url: '/next' })).toEqual({ reset: false });
    expect(svelteGotoOptionsFor({ resetScroll: false, url: '/next' })).toEqual({ preserveScroll: true });
    expect(svelteGotoOptionsFor({ keepFocus: false, replace: true, resetScroll: false, url: '/next' })).toEqual({
      preserveScroll: true,
      replace: true,
    });
    expect(svelteGotoOptionsFor({ url: '/next' })).toEqual({});
    expect(svelteGotoOptionsFor({ resetScroll: true, url: '/next' })).toEqual({});
    expect(() => svelteGotoOptionsFor({ keepFocus: true, url: '/next' })).toThrow(
      'SvelteKit 3 resets focus whenever it resets scroll',
    );
  });

  describe('the address the page is heading to', () => {
    const headingFixture = (initialUrl = 'http://local/?q=first') => {
      let current = new URL(initialUrl);
      let routerTarget: URL | null = null;
      let changes = 0;
      let remembered: SentNavigation | null = null;
      const settles: Array<{ readonly reject: (cause: unknown) => void; readonly resolve: () => void }> = [];
      const heading = createNavigationHeading({
        currentUrl: () => current,
        navigatingUrl: () => routerTarget,
        // A cell that counts its writes, as a reactive one would notify a rendered address.
        sent: {
          get current() {
            return remembered;
          },
          set current(next) {
            changes += 1;
            remembered = next;
          },
        },
        staysOnPage: (url) => url.pathname === '/' || url.pathname.startsWith('/sessions/'),
      });
      const goto = heading.track(
        (_url: string | URL, _options?: { readonly replace?: boolean }) =>
          new Promise<void>((resolve, reject) => {
            settles.push({ reject, resolve });
          }),
      );
      return {
        changes: () => changes,
        goto,
        heading,
        land: (url: string) => {
          current = new URL(url, current);
        },
        // Each call is a navigation the router started, reported with a target object of its own.
        router: (url: string | null) => {
          routerTarget = url === null ? null : new URL(url, current);
        },
        settles,
      };
    };

    test('is the current address while nothing is on its way', () => {
      const fixture = headingFixture();
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?q=first');
      fixture.land('/?q=landed');
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?q=landed');
    });

    test('is a sent target from the moment it is sent until its navigation settles', async () => {
      const fixture = headingFixture();
      const sent = fixture.goto('/?q=second', { replace: true });
      // The router reports a navigation only after it resolved its route, a few microtasks later.
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?q=second');
      expect(fixture.changes()).toBe(1);
      fixture.router('/?q=second');
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?q=second');
      fixture.land('/?q=second');
      fixture.router(null);
      fixture.settles[0]?.resolve();
      await sent;
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?q=second');
      expect(fixture.changes()).toBe(2);
      fixture.land('/?q=third');
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?q=third');
    });

    test('is the last sent target: an earlier navigation settling does not clear a later one', async () => {
      const fixture = headingFixture();
      const first = fixture.goto('/?q=second');
      fixture.goto('/?q=third').catch(() => undefined);
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?q=third');
      fixture.settles[0]?.resolve();
      await first;
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?q=third');
    });

    test('forgets a sent target whose navigation failed', async () => {
      const fixture = headingFixture();
      const sent = fixture.goto('/?q=second');
      fixture.settles[0]?.reject(new Error('synthetic navigation failure'));
      await expect(sent).rejects.toThrow('synthetic navigation failure');
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?q=first');
    });

    test('is the router target of a navigation started after the one sent here (a link, a traversal)', () => {
      const fixture = headingFixture();
      // A navigation of the router that was already on its way when this one was sent is older.
      fixture.router('/?q=older');
      fixture.goto('/?q=second').catch(() => undefined);
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?q=second');
      fixture.router('/?q=second');
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?q=second');
      fixture.router('/?tab=sessions');
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?tab=sessions');
    });

    test('is a later navigation whose address equals the one the router reported when the target was sent', () => {
      // History holds [/?tab=sessions, /] and the page shows /.
      const fixture = headingFixture('http://local/');
      // A Sessions link: the router reports X.
      fixture.router('/?tab=sessions');
      // A filter committed before X lands is built on X and sent; the router then reports it.
      fixture.goto('/?tab=sessions&q=a').catch(() => undefined);
      fixture.router('/?tab=sessions&q=a');
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?tab=sessions&q=a');
      // Back: the traversal targets the earlier entry, whose address is exactly X. It started after
      // the sent target was reported, so it is the heading.
      fixture.router('/?tab=sessions');
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?tab=sessions');
    });

    test('keeps the target sent here while the router still reports the older navigation it was built on', () => {
      const fixture = headingFixture('http://local/');
      fixture.router('/?tab=sessions');
      fixture.goto('/?tab=sessions&q=a').catch(() => undefined);
      // The router has not reported the sent target yet: X is the older navigation, still reported.
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?tab=sessions&q=a');
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?tab=sessions&q=a');
    });

    test('is the current address once a later navigation landed before the one sent here settled', () => {
      const fixture = headingFixture();
      fixture.goto('/?q=second').catch(() => undefined);
      // A link started after it: the router reports it, and it lands while the aborted navigation
      // sent here has not settled yet.
      fixture.router('/?tab=sessions');
      fixture.land('/?tab=sessions');
      fixture.heading.landed();
      fixture.router(null);
      expect(fixture.settles).toHaveLength(1);
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?tab=sessions');
    });

    test('keeps the target sent here when an older navigation lands while the router reports it', () => {
      const fixture = headingFixture();
      fixture.goto('/?q=second').catch(() => undefined);
      fixture.router('/?q=second');
      fixture.land('/?q=older');
      fixture.heading.landed();
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/?q=second');
    });

    test('is the router target of a navigation this layer did not send', () => {
      const fixture = headingFixture();
      fixture.router('/sessions/row-1?q=first');
      expect(fixture.heading.headingUrl()?.href).toBe('http://local/sessions/row-1?q=first');
    });

    test('is no address of this page while a navigation on its way leaves it', () => {
      const fixture = headingFixture();
      fixture.router('/work');
      expect(fixture.heading.headingUrl()).toBeNull();
      fixture.router(null);
      fixture.goto('/skills').catch(() => undefined);
      expect(fixture.heading.headingUrl()).toBeNull();
    });

    test('is what a Svelte navigation port answers, and the current address for the in-memory port', () => {
      const fixture = headingFixture();
      const port = createSvelteNavigationPort({
        getCurrentUrl: () => new URL('http://local/?q=first'),
        goto: fixture.goto,
        headingUrl: fixture.heading.headingUrl,
        history: { go: () => undefined },
      });
      fixture.goto('/?q=second').catch(() => undefined);
      expect(port.headingUrl()?.href).toBe('http://local/?q=second');
      const withoutHeading = createSvelteNavigationPort({
        getCurrentUrl: () => new URL('http://local/?q=first'),
        goto: () => Promise.resolve(),
        history: { go: () => undefined },
      });
      expect(withoutHeading.headingUrl()?.href).toBe('http://local/?q=first');
      expect(createMemoryNavigationPort('http://local/?q=memory').headingUrl()?.href).toBe('http://local/?q=memory');
    });
  });

  test('[url:history.replace-push-back-forward] in-memory history preserves push, replace, back and forward', async () => {
    const port = createMemoryNavigationPort('http://local/?utm=kept');
    await port.navigate({ resetScroll: false, url: '/first?utm=kept&q=first' });
    await port.navigate({ replace: true, resetScroll: false, url: '/replacement?utm=kept&q=replaced' });
    await port.navigate({ resetScroll: false, url: '/last?utm=kept&q=last' });
    port.traverse(-1);
    expect(port.currentUrl().pathname).toBe('/replacement');
    expect(port.currentUrl().searchParams.get('q')).toBe('replaced');
    port.traverse(-1);
    expect(port.currentUrl().pathname).toBe('/');
    port.traverse(1);
    expect(port.currentUrl().pathname).toBe('/replacement');
    port.traverse(1);
    expect(port.currentUrl().searchParams.get('q')).toBe('last');
    expect(port.entries().every((url) => url.searchParams.get('utm') === 'kept')).toBe(true);
    expect(port.entries().map((url) => url.pathname)).toEqual(['/', '/replacement', '/last']);
  });

  test('[url:session.drawer-identity] retains structured local/exact identity without adding URL state', async () => {
    const port = createMemoryNavigationPort('http://local/?tab=sessions');
    const drawer = createDrawerIdentityOwner();
    expect(drawer.current()).toEqual({ key: null, revision: null, target: null });
    drawer.select({ kind: 'local', rowKey: 'local-row' });
    expect(drawer.current()).toEqual({
      key: 'local-row',
      revision: null,
      target: { kind: 'local', rowKey: 'local-row' },
    });
    drawer.select({ campaignKey: 'campaign-a', kind: 'served', revision: 'revision-1', rowKey: 'same-row' });
    await port.navigate({ url: '/?tab=overview' });
    port.traverse(-1);
    expect(drawer.current()).toEqual({
      key: 'same-row',
      revision: 'revision-1',
      target: { campaignKey: 'campaign-a', kind: 'served', revision: 'revision-1', rowKey: 'same-row' },
    });
    drawer.select({ campaignKey: 'campaign-b', kind: 'served', revision: 'revision-1', rowKey: 'same-row' });
    const collisionIdentity = drawer.current();
    expect(collisionIdentity.target?.kind === 'served' && collisionIdentity.target.campaignKey).toBe('campaign-b');
    expect(['j', 'ArrowDown'].map(drawerCommandForKey)).toEqual(['next', 'next']);
    expect(['k', 'ArrowUp'].map(drawerCommandForKey)).toEqual(['previous', 'previous']);
    drawer.select({ campaignKey: 'campaign-b', kind: 'served', revision: 'revision-1', rowKey: 'next-row' });
    expect(drawer.current().target).toMatchObject({ campaignKey: 'campaign-b', rowKey: 'next-row' });
    expect(drawerCommandForKey('Escape')).toBe('close');
    expect(drawerCommandForKey('Enter')).toBeUndefined();
    expect([...port.currentUrl().searchParams.keys()]).toEqual(['tab']);
    drawer.clear();
    expect(drawer.current()).toEqual({ key: null, revision: null, target: null });
    expect(port.currentUrl().searchParams.get('tab')).toBe('sessions');
  });

  test('reports typed async navigation failures without swallowing rejection', async () => {
    const failure = new Error('synthetic navigation failure');
    const observed: unknown[] = [];
    const port = createSvelteNavigationPort({
      getCurrentUrl: () => new URL('http://local/'),
      goto: () => Promise.reject(failure),
      history: { go: () => undefined },
      onFailure: (value) => observed.push(value),
    });
    await expect(port.navigate({ url: '/next' })).rejects.toBe(failure);
    expect(observed).toEqual([{ cause: failure, intent: { url: '/next' } }]);
  });

  test('[url:history.replace-push-back-forward] classifies explicit scroll without blanket framework override', () => {
    expect(scrollDirectiveFor({ requestedReset: false, type: 'goto' })).toEqual({ kind: 'preserve' });
    expect(scrollDirectiveFor({ requestedReset: true, type: 'link' })).toEqual({ kind: 'reset' });
    expect(scrollDirectiveFor({ restoredPosition: { x: 4, y: 90 }, type: 'popstate' })).toEqual({
      kind: 'restore',
      x: 4,
      y: 90,
    });
    expect(scrollDirectiveFor({ type: 'enter' })).toEqual({ kind: 'framework' });
  });

  test('[url:history.replace-push-back-forward] applies preserve/reset after render including zero coordinates', () => {
    const fixture = scrollFixture();
    fixture.before({ fromKey: 'a', requestedReset: false, toKey: 'b', type: 'goto' });
    fixture.after('b');
    expect(fixture.applied).toEqual([]);
    fixture.flush();
    expect(fixture.applied).toEqual([{ x: 0, y: 0 }]);
    fixture.setPosition({ x: 8, y: 9 });
    fixture.before({ fromKey: 'b', requestedReset: true, toKey: 'c', type: 'link' });
    fixture.after('c');
    fixture.flush();
    expect(fixture.applied.at(-1)).toEqual({ x: 0, y: 0 });
    fixture.before({ fromKey: 'c', toKey: 'd', type: 'enter' });
    fixture.after('d');
    fixture.flush();
    expect(fixture.applied).toHaveLength(2);
  });

  test('[url:history.replace-push-back-forward] restores popstate and cancels stale scheduled work', () => {
    const fixture = scrollFixture();
    fixture.before({ fromKey: 'a', requestedReset: true, toKey: 'b', type: 'goto' });
    fixture.after('b');
    fixture.flush();
    fixture.setPosition({ x: 20, y: 30 });
    fixture.before({ fromKey: 'b', toKey: 'a', type: 'popstate' });
    fixture.after('a');
    fixture.before({ fromKey: 'a', requestedReset: false, toKey: 'c', type: 'goto' });
    expect(fixture.cancelled()).toBe(1);
    fixture.flush();
    expect(fixture.applied).toEqual([{ x: 0, y: 0 }]);
    fixture.after('c');
    fixture.flush();
    expect(fixture.applied.at(-1)).toEqual({ x: 20, y: 30 });
  });

  test('[url:history.replace-push-back-forward] lifecycle cancellation/disposal is idempotent and remountable', () => {
    const first = scrollFixture();
    first.before({ fromKey: 'a', requestedReset: false, toKey: 'b', type: 'goto' });
    first.after('b');
    first.lifecycle.cancel();
    first.flush();
    first.lifecycle.dispose();
    first.lifecycle.dispose();
    expect(first.applied).toEqual([]);
    expect(first.disposed()).toBe(2);
    const remounted = scrollFixture();
    remounted.before({ fromKey: 'b', requestedReset: true, toKey: 'c', type: 'goto' });
    remounted.after('c');
    remounted.flush();
    expect(remounted.applied).toEqual([{ x: 0, y: 0 }]);
  });
});
