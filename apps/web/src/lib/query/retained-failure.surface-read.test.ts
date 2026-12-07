import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { plugin } from 'bun';
import { compileModule } from 'svelte/compiler';

const NAMESPACE = 'retained-failure-client';
const NAMESPACED = new RegExp(`^${NAMESPACE}:`, 'u');
const ANY_PATH = /.*/u;
const HELPER = fileURLToPath(new URL('./retained-failure.svelte.ts', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./retained-failure.fixture.svelte.ts', import.meta.url));
const HELPER_IMPORT = /from\s*(['"])\.\/retained-failure\.svelte\1/gu;
const SVELTE_IMPORT = /from\s*(['"])svelte\1/gu;
const SERVER_ENTRY = /index-server\.js$/u;

/** Bun resolves `svelte` to its server entry; the client one owns `flushSync` and `untrack` as a browser sees them. */
const svelteServerEntry = fileURLToPath(import.meta.resolve('svelte'));
if (!SERVER_ENTRY.test(svelteServerEntry)) {
  throw new Error(`Expected the svelte server entry, got ${svelteServerEntry}.`);
}
const svelteClientEntry = svelteServerEntry.replace(SERVER_ENTRY, 'index-client.js');

// The helper and its fixture are compiled for the client under their own namespace, so `$state` and
// `$effect` behave as they do in the browser. The namespace gives them module instances of their own:
// another test file of the same `bun test` run may already have loaded the helper as plain TypeScript.
plugin({
  name: 'retained failure rune modules (client)',
  setup(build) {
    build.onResolve({ filter: NAMESPACED }, ({ path }) => ({
      namespace: NAMESPACE,
      path: path.slice(NAMESPACE.length + 1),
    }));
    build.onLoad({ filter: ANY_PATH, namespace: NAMESPACE }, async ({ path }) => {
      const source = await Bun.file(path).text();
      const stripped = new Bun.Transpiler({ loader: 'ts' }).transformSync(source);
      const { js } = compileModule(stripped, { filename: path, generate: 'client' });
      return {
        contents: js.code
          .replace(SVELTE_IMPORT, `from ${JSON.stringify(svelteClientEntry)}`)
          .replace(HELPER_IMPORT, `from ${JSON.stringify(`${NAMESPACE}:${HELPER}`)}`),
        loader: 'js',
      };
    });
  },
});

const { mountReportSurface, mountSurfaceRead } = (await import(
  `${NAMESPACE}:${FIXTURE}`
)) as typeof import('./retained-failure.fixture.svelte');

const ownerRead = new Error('the bootstrap could not be read');
const ownerRefused = new Error('the bootstrap refused');
const ownedByOwner = (failure: Error): boolean => failure === ownerRead;

describe('report surface read', () => {
  test('asks the query again once, when the owner of its failure answers', () => {
    const surface = mountSurfaceRead({
      initial: { error: ownerRead, fetchStatus: 'idle', status: 'success' },
      ownedByOwner,
      ownerFailure: ownerRefused,
    });
    expect(surface.refetches).toBe(0);
    expect(surface.reported?.failure).toBeNull();

    surface.setOwnerFailure(null);
    expect(surface.refetches).toBe(1);

    // The refetch starts: the observer notifies with the same failure, now fetching, and again later.
    // Asking again here would cancel the acquisition that refetch started.
    surface.notify({ error: ownerRead, fetchStatus: 'fetching', status: 'success' });
    surface.notify({ error: ownerRead, fetchStatus: 'fetching', status: 'success' });
    expect(surface.refetches).toBe(1);
    surface.dispose();
  });

  test('hands the surface its own failure and leaves the owned one to the owner', () => {
    const ownFailure = new Error('the focused read failed');
    const surface = mountSurfaceRead({
      initial: { error: ownFailure, fetchStatus: 'idle', status: 'success' },
      ownedByOwner,
      ownerFailure: null,
    });
    expect(surface.reported?.failure).toBe(ownFailure);
    expect(surface.refetches).toBe(0);
    surface.dispose();
  });
});

type Observation = Parameters<typeof mountReportSurface>[0]['bootstrap'];
const failed = (error: Error): Observation => ({ error, fetchStatus: 'idle', status: 'error' });
const answered: Observation = { error: null, fetchStatus: 'idle', status: 'success' };
const bootstrapFailure = new Error('the bootstrap refresh was refused');
const bootstrapOtherFailure = new Error('the bootstrap refresh failed to fetch');
const destinationFailure = new Error('the focused read failed');
const destinationOtherFailure = new Error('the focused read failed again');
const notOwned = (): boolean => false;
const sourceOf = (failure: Error): 'bootstrap' | 'destination' =>
  failure === bootstrapFailure || failure === bootstrapOtherFailure ? 'bootstrap' : 'destination';
const orders = ['bootstrap first', 'destination first'] as const;

interface FlushCell {
  readonly before: { readonly bootstrap: Observation; readonly destination: Observation };
  readonly bootstrap: string;
  readonly destination: string;
  readonly next: { readonly bootstrap?: Observation | undefined; readonly destination?: Observation | undefined };
  readonly retried: 'bootstrap' | 'destination';
  readonly shownAfter: Error | null;
}

// Each cell starts with a failure shown and its Retry asked; then both reads change in ONE flush.
// Table A: the bootstrap's failure is shown, its Retry asked and its read still fetched.
const bootstrapChanges = [
  ['recovers', answered],
  ['fails again with another failure', failed(bootstrapOtherFailure)],
  ['does not change', undefined],
] as const;
const destinationChanges = [
  ['fails', answered, failed(destinationFailure)],
  ['fails with another failure', failed(destinationFailure), failed(destinationOtherFailure)],
  ['recovers', failed(destinationFailure), answered],
  ['does not change', failed(destinationFailure), undefined],
] as const;
const tableA: FlushCell[] = bootstrapChanges.flatMap(([bootstrap, bootstrapNext]) =>
  destinationChanges.map(([destination, destinationBefore, destinationNext]): FlushCell => {
    const bootstrapAfter = bootstrapNext ?? { ...failed(bootstrapFailure), fetchStatus: 'fetching' };
    const destinationAfter = destinationNext ?? destinationBefore;
    return {
      before: {
        bootstrap: { ...failed(bootstrapFailure), fetchStatus: 'fetching' },
        destination: destinationBefore,
      },
      bootstrap,
      destination,
      next: { bootstrap: bootstrapNext, destination: destinationNext },
      retried: 'bootstrap',
      shownAfter: bootstrapAfter.error ?? destinationAfter.error,
    };
  }),
);
// Table B: the bootstrap answered, the destination's failure is shown, its Retry asked and its read still
// fetched.
const destinationFetching: Observation = { ...failed(destinationFailure), fetchStatus: 'fetching' };
const tableB: FlushCell[] = (
  [
    ['fails', failed(bootstrapFailure)],
    ['does not change', undefined],
  ] as const
).flatMap(([bootstrap, bootstrapNext]) =>
  (
    [
      ['fails with another failure', failed(destinationOtherFailure)],
      ['recovers', answered],
      ['does not change', undefined],
    ] as const
  ).map(
    ([destination, destinationNext]): FlushCell => ({
      before: { bootstrap: answered, destination: destinationFetching },
      bootstrap,
      destination,
      next: { bootstrap: bootstrapNext, destination: destinationNext },
      retried: 'destination',
      shownAfter: bootstrapNext?.error ?? (destinationNext ?? destinationFetching).error,
    }),
  ),
);

describe('a kept report surface over one flush that changes both reads', () => {
  for (const [table, cells] of [
    ['bootstrap shown', tableA],
    ['destination shown', tableB],
  ] as const) {
    for (const cell of cells) {
      for (const order of orders) {
        test(`${table}: the bootstrap ${cell.bootstrap}, the destination ${cell.destination} (${order})`, async () => {
          const surface = mountReportSurface({ ...cell.before, ownedByOwner: notOwned });
          const shownBefore = cell.retried === 'bootstrap' ? bootstrapFailure : destinationFailure;
          expect(surface.renders.at(-1)?.shown).toBe(shownBefore);
          await surface.retryShown();
          expect(surface.retried).toEqual([cell.retried]);
          surface.deliver(cell.next, order);
          const shown = surface.renders.map((render) => render.shown);
          // The region names what the reads now have: at its last render, or as before when the flush
          // did not render it again.
          expect(shown.length > 0 ? shown.at(-1) : shownBefore).toBe(cell.shownAfter);
          if (cell.shownAfter === null) {
            // The region goes once: focus moves to the results only then, and nothing mounts again after.
            expect(shown.indexOf(null)).toBeGreaterThanOrEqual(0);
            expect(shown.slice(shown.indexOf(null))).toEqual(shown.slice(shown.indexOf(null)).map(() => null));
          } else {
            // The region is never absent, so it stays the same element and its Retry keeps focus; and no
            // render names a failure the reads no longer have.
            expect(shown).toEqual(shown.map(() => cell.shownAfter));
          }
          // Retry asks the read the region names now, not the one it asked before the flush.
          await surface.retryShown();
          expect(surface.retried).toEqual(
            cell.shownAfter === null ? [cell.retried] : [cell.retried, sourceOf(cell.shownAfter)],
          );
          surface.dispose();
        });
      }
    }
  }
});
