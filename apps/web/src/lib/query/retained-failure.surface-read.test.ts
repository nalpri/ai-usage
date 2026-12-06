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

const { mountSurfaceRead } = (await import(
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

  test('reports its own failure to the surface and leaves the owned one to the owner', () => {
    const ownFailure = new Error('the focused read failed');
    const surface = mountSurfaceRead({
      initial: { error: ownFailure, fetchStatus: 'idle', status: 'success' },
      ownedByOwner,
      ownerFailure: null,
    });
    expect(surface.reported?.failure).toBe(ownFailure);
    expect(surface.refetches).toBe(0);
    surface.dispose();
    expect(surface.reported).toBeNull();
  });
});
