import { describe, expect, test } from 'bun:test';
import { createShellNavigationOwner } from './navigation-owner-context';

const currentUrl = () => new URL('http://localhost/?tab=sessions');
const detailUrl = new URL('http://localhost/sessions/row-1?tab=sessions');
const otherUrl = new URL('http://localhost/sessions/row-2?tab=sessions');

/**
 * SvelteKit's `navigating` as the shell passes it: `to` is read anew on every access, and its `url`
 * is the one object the router made for the navigation it reports.
 */
const routerReporting = (target: () => URL | null) => ({
  get to() {
    const url = target();
    return url === null ? null : { url };
  },
});

const pendingNavigation = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((onResolve) => {
    resolve = onResolve;
  });
  return { promise, resolve: () => resolve() };
};

describe('shell navigation ownership', () => {
  test('keeps two application instances isolated and consumes only the matching goto once', async () => {
    const navigation = pendingNavigation();
    const first = createShellNavigationOwner({ currentUrl, goto: () => navigation.promise });
    const second = createShellNavigationOwner({ currentUrl, goto: () => navigation.promise });
    const opening = first.goto(detailUrl, { replace: true });

    expect(second.consumeIntent('goto', detailUrl).replace).toBe(false);
    expect(first.consumeIntent('popstate', detailUrl).replace).toBe(false);
    expect(first.consumeIntent('link', detailUrl).replace).toBe(false);
    expect(first.consumeIntent('goto', otherUrl).replace).toBe(false);
    expect(first.consumeIntent('goto', detailUrl).replace).toBe(true);
    expect(first.consumeIntent('goto', detailUrl).replace).toBe(false);
    navigation.resolve();
    await opening;
  });

  test('cleans up cancellation before beforeNavigate without marking the next navigation', async () => {
    const navigation = pendingNavigation();
    const owner = createShellNavigationOwner({ currentUrl, goto: () => navigation.promise });
    const cancelled = owner.goto(detailUrl, { replace: true });
    navigation.resolve();
    await cancelled;
    expect(owner.consumeIntent('goto', detailUrl).replace).toBe(false);
  });

  test('cleans up a rejected goto and preserves the original failure', async () => {
    const failure = new Error('Navigation cancelled');
    const owner = createShellNavigationOwner({
      currentUrl,
      goto: () => Promise.reject(failure),
    });
    await expect(owner.goto(detailUrl, { replace: true })).rejects.toBe(failure);
    expect(owner.consumeIntent('goto', detailUrl).replace).toBe(false);
  });

  test('an older cancellation cannot clear a newer replacement to the same destination', async () => {
    const first = pendingNavigation();
    const second = pendingNavigation();
    let calls = 0;
    const owner = createShellNavigationOwner({
      currentUrl,
      goto: () => (++calls === 1 ? first.promise : second.promise),
    });
    const older = owner.goto(detailUrl, { replace: true });
    const newer = owner.goto(detailUrl, { replace: true });
    first.resolve();
    await older;
    expect(owner.consumeIntent('goto', detailUrl).replace).toBe(true);
    second.resolve();
    await newer;
  });

  test('keeps normal pushes distinct from replacements and forwards history state unchanged', async () => {
    const navigation = pendingNavigation();
    const calls: unknown[] = [];
    const owner = createShellNavigationOwner({
      currentUrl,
      goto: (url, gotoOptions) => {
        calls.push({ options: gotoOptions, url });
        return navigation.promise;
      },
    });
    const options = {
      reset: false,
      state: { aiUsageNavigationKey: 'entry-1' },
    };
    const opening = owner.goto('/sessions/row-1?tab=sessions', options);
    expect(owner.consumeIntent('goto', detailUrl).replace).toBe(false);
    expect(calls).toEqual([{ options, url: '/sessions/row-1?tab=sessions' }]);
    navigation.resolve();
    await opening;
  });

  test('keeps scroll preservation for the shell instead of passing it to SvelteKit', async () => {
    const navigation = pendingNavigation();
    const calls: unknown[] = [];
    const owner = createShellNavigationOwner({
      currentUrl,
      goto: (url, options) => {
        calls.push({ options, url });
        return navigation.promise;
      },
    });
    const opening = owner.goto(detailUrl, { preserveScroll: true, replace: true });
    expect(calls).toEqual([{ options: { replace: true }, url: detailUrl }]);
    expect(owner.consumeIntent('link', detailUrl)).toEqual({ preserveScroll: false, replace: false });
    expect(owner.consumeIntent('goto', detailUrl)).toEqual({ preserveScroll: true, replace: true });
    expect(owner.consumeIntent('goto', detailUrl)).toEqual({ preserveScroll: false, replace: false });
    navigation.resolve();
    await opening;
  });

  // SvelteKit 3 skips `beforeNavigate` for a goto that starts while another navigation is in
  // flight, so `onNavigate` reads the goto's intent instead and must not take it from the goto.
  test('peeks at a pending goto intent without consuming it', async () => {
    const navigation = pendingNavigation();
    const owner = createShellNavigationOwner({ currentUrl, goto: () => navigation.promise });
    const opening = owner.goto(detailUrl, { preserveScroll: true });

    expect(owner.peekIntent('link', detailUrl)).toEqual({ preserveScroll: false, replace: false });
    expect(owner.peekIntent('goto', otherUrl)).toEqual({ preserveScroll: false, replace: false });
    expect(owner.peekIntent('goto', null)).toEqual({ preserveScroll: false, replace: false });
    expect(owner.peekIntent('goto', detailUrl)).toEqual({ preserveScroll: true, replace: false });
    expect(owner.peekIntent('goto', detailUrl)).toEqual({ preserveScroll: true, replace: false });
    expect(owner.consumeIntent('goto', detailUrl)).toEqual({ preserveScroll: true, replace: false });
    expect(owner.peekIntent('goto', detailUrl)).toEqual({ preserveScroll: false, replace: false });
    navigation.resolve();
    await opening;
  });

  test('a settled or rejected goto leaves no intent to peek at', async () => {
    const navigation = pendingNavigation();
    const settled = createShellNavigationOwner({ currentUrl, goto: () => navigation.promise });
    const opening = settled.goto(detailUrl, { preserveScroll: true });
    navigation.resolve();
    await opening;
    const failure = new Error('navigation aborted');
    const rejected = createShellNavigationOwner({ currentUrl, goto: () => Promise.reject(failure) });
    await expect(rejected.goto(detailUrl, { preserveScroll: true })).rejects.toBe(failure);

    expect(settled.peekIntent('goto', detailUrl)).toEqual({ preserveScroll: false, replace: false });
    expect(rejected.peekIntent('goto', detailUrl)).toEqual({ preserveScroll: false, replace: false });
  });

  test('a newer push to the same URL supersedes an unconsumed replacement intent', async () => {
    const navigation = pendingNavigation();
    const owner = createShellNavigationOwner({ currentUrl, goto: () => navigation.promise });
    const replaced = owner.goto(detailUrl, { replace: true });
    const pushed = owner.goto(detailUrl);
    expect(owner.consumeIntent('goto', detailUrl).replace).toBe(false);
    navigation.resolve();
    await Promise.all([replaced, pushed]);
  });
});

describe('the address the report is heading to', () => {
  test('is the target of a shell goto from the call until it settles, built on by the next one', async () => {
    const navigation = pendingNavigation();
    const owner = createShellNavigationOwner({ currentUrl, goto: () => navigation.promise });
    expect(owner.headingUrl()?.href).toBe('http://localhost/?tab=sessions');
    const sent = owner.goto('/?tab=sessions&q=report');
    expect(owner.headingUrl()?.href).toBe('http://localhost/?tab=sessions&q=report');
    navigation.resolve();
    await sent;
    expect(owner.headingUrl()?.href).toBe('http://localhost/?tab=sessions');
  });

  test('is the target of a report link the router reports, and no report address while leaving it', () => {
    let routerTarget: URL | null = new URL('http://localhost/?tab=models');
    const owner = createShellNavigationOwner({
      currentUrl,
      goto: () => Promise.resolve(),
      navigating: routerReporting(() => routerTarget),
    });
    expect(owner.headingUrl()?.href).toBe('http://localhost/?tab=models');
    routerTarget = new URL('http://localhost/work');
    expect(owner.headingUrl()).toBeNull();
  });

  test('is a Back to the address the router reported when a filter was sent on it', () => {
    let routerTarget: URL | null = new URL('http://localhost/?tab=sessions');
    const owner = createShellNavigationOwner({
      currentUrl: () => new URL('http://localhost/'),
      goto: () => new Promise<void>(() => undefined),
      navigating: routerReporting(() => routerTarget),
    });
    owner.goto('/?tab=sessions&q=report').catch(() => undefined);
    // The router still reports the Sessions link the filter was built on: the filter is the heading.
    expect(owner.headingUrl()?.href).toBe('http://localhost/?tab=sessions&q=report');
    routerTarget = new URL('http://localhost/?tab=sessions&q=report');
    expect(owner.headingUrl()?.href).toBe('http://localhost/?tab=sessions&q=report');
    // Back to the entry with the Sessions address: a navigation started after the filter.
    routerTarget = new URL('http://localhost/?tab=sessions');
    expect(owner.headingUrl()?.href).toBe('http://localhost/?tab=sessions');
  });

  test('keeps a filter sent while the router still reports the older navigation it was built on', () => {
    const sessionsLink = new URL('http://localhost/?tab=sessions');
    const owner = createShellNavigationOwner({
      currentUrl: () => new URL('http://localhost/'),
      goto: () => new Promise<void>(() => undefined),
      navigating: routerReporting(() => sessionsLink),
    });
    owner.goto('/?tab=sessions&q=report').catch(() => undefined);
    // Read twice while the same navigation is on its way: the owner keeps the router's own object,
    // never a copy, so the Sessions link stays the older navigation and the filter the heading.
    expect(owner.headingUrl()?.href).toBe('http://localhost/?tab=sessions&q=report');
    expect(owner.headingUrl()?.href).toBe('http://localhost/?tab=sessions&q=report');
  });

  test('forgets a sent target once another navigation lands', () => {
    let current = new URL('http://localhost/?tab=sessions');
    let routerTarget: URL | null = null;
    const owner = createShellNavigationOwner({
      currentUrl: () => current,
      goto: () => new Promise<void>(() => undefined),
      navigating: routerReporting(() => routerTarget),
    });
    owner.goto('/?tab=sessions&q=report').catch(() => undefined);
    routerTarget = new URL('http://localhost/?tab=models');
    current = routerTarget;
    owner.landed();
    routerTarget = null;
    expect(owner.headingUrl()?.href).toBe('http://localhost/?tab=models');
  });
});
