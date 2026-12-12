import { describe, expect, test } from 'bun:test';
import { atmosphereContours } from './header-atmosphere';
import { routedPage } from './kit-router.fixture';
import { shellManagementDestinations } from './navigation';
import { shouldTransitionNavigation, transitionDirection } from './view-transitions';

/** One end of a navigation as SvelteKit hands it over: the address and the router's match of it. */
const end = routedPage;

describe('workspace atmosphere', () => {
  test('geometry is bounded, deterministic and varied by section', () => {
    const sections = ['Usage overview', 'One thread per task.', 'Campaigns', 'Skills', 'Sources', 'Sync', 'Delegation'];
    const geometries = sections.map((section) => atmosphereContours(section));
    for (const [index, section] of sections.entries()) {
      expect(geometries[index]).toEqual(atmosphereContours(section));
      expect(geometries[index]).toHaveLength(36);
    }
    expect(new Set(geometries.map((paths) => paths.join(''))).size).toBe(sections.length);
  });
});

describe('navigation motion policy', () => {
  test('path and report tab changes transition', () => {
    expect(shouldTransitionNavigation(end('/'), end('/work'), false)).toBe(true);
    expect(shouldTransitionNavigation(end('/'), end('/?tab=sessions'), false)).toBe(true);
    expect(shouldTransitionNavigation(end('/sessions/abc?tab=sessions'), end('/sessions/abc?tab=models'), false)).toBe(
      true,
    );
  });
  test('report refinements, hashes and non-report tabs do not transition', () => {
    for (const search of ['?filter=x', '?range=week', '?sort=cost', '?selection=1', '#details', '?tab=overview']) {
      expect(shouldTransitionNavigation(end('/'), end(`/${search}`), false)).toBe(false);
    }
    expect(shouldTransitionNavigation(end('/work'), end('/work?tab=other'), false)).toBe(false);
  });
  test('reduced motion and missing endpoints opt out', () => {
    expect(shouldTransitionNavigation(end('/'), end('/work'), true)).toBe(false);
    expect(shouldTransitionNavigation(null, end('/work'), false)).toBe(false);
    expect(shouldTransitionNavigation(end('/'), null, false)).toBe(false);
  });
  test('Analysis refinements and aliases remain in the same primary destination', () => {
    for (const [from, to] of [
      ['/?tab=models', '/?tab=projects'],
      ['/?tab=providers', '/?tab=harness-providers'],
      ['/?tab=harnesses', '/?tab=harness-providers'],
      ['/?tab=garbage', '/'],
    ] as const) {
      expect(shouldTransitionNavigation(end(from), end(to), false)).toBe(false);
    }
  });
  test('layout-owned report and management panels do not transition the page', () => {
    for (const [from, to] of [
      ['/', '/sessions/x'],
      ['/campaigns/k', '/'],
      ['/skills', '/skills/global/a'],
      ['/skills/global/a', '/skills/projects/p/b'],
      ['/skills', '/skills/matrix'],
    ] as const) {
      expect(shouldTransitionNavigation(end(from), end(to), false)).toBe(false);
    }
  });
  test('direction follows rail ordering or history delta', () => {
    expect(transitionDirection(end('/work'), end('/'))).toBe('forwards');
    expect(transitionDirection(end('/sources'), end('/'))).toBe('backwards');
    expect(transitionDirection(end('/work'), end('/'), -1)).toBe('backwards');
    expect(transitionDirection(end('/sessions/x?tab=sessions'), end('/?tab=models'))).toBe('forwards');
    expect(transitionDirection(end('/unknown'), end('/campaigns'))).toBe('backwards');
    expect(transitionDirection(end('/delegation'), end('/unknown'))).toBe('forwards');
  });
});

/** The management destinations in the order the rail shows them; the direction between two of them follows it. */
const managementRailOrder: readonly string[] = shellManagementDestinations.map(({ href }) => href);

/** Every ordered pair of two different management destinations, with the direction the rail order gives it. */
const managementPairs: readonly (readonly [string, string, 'forwards' | 'backwards'])[] = managementRailOrder.flatMap(
  (from, fromIndex) =>
    managementRailOrder.flatMap((to, toIndex) =>
      fromIndex === toIndex ? [] : [[from, to, toIndex > fromIndex ? 'forwards' : 'backwards'] as const],
    ),
);

const pairGoing = (direction: 'forwards' | 'backwards'): readonly [string, string] => {
  const pair = managementPairs.find(([, , railDirection]) => railDirection === direction);
  if (pair === undefined) {
    throw new Error(`the rail has no pair of management destinations going ${direction}`);
  }
  return [pair[0], pair[1]];
};

describe('direction between two management destinations', () => {
  test.each(managementPairs)('%s to %s with no history delta is %s by the rail order', (from, to, railDirection) => {
    expect(transitionDirection(end(from), end(to))).toBe(railDirection);
  });

  test('a history delta wins over the rail order', () => {
    const [forwardsFrom, forwardsTo] = pairGoing('forwards');
    const [backwardsFrom, backwardsTo] = pairGoing('backwards');
    expect(transitionDirection(end(forwardsFrom), end(forwardsTo), -1)).toBe('backwards');
    expect(transitionDirection(end(backwardsFrom), end(backwardsTo), 1)).toBe('forwards');
  });
});
