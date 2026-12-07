import { describe, expect, test } from 'bun:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { QueryStatus } from '@tanstack/svelte-query';
import { plugin } from 'bun';
import { compileModule } from 'svelte/compiler';
import type { QueryFailureObservation } from '../../query/retained-failure.svelte';
import { DelegationSettingsReadError } from '../../rpc/delegation-client';
import type { DelegationSettingsLoadFailure } from './delegation-load';

const NAMESPACE = 'delegation-settings-failure-client';
const NAMESPACED = new RegExp(`^${NAMESPACE}:`, 'u');
const ANY_PATH = /.*/u;
const RUNE_MODULE = /\.svelte\.ts$/u;
const RELATIVE_IMPORT = /from\s*(['"])(\.{1,2}\/[^'"]+)\1/gu;
const SVELTE_IMPORT = /from\s*(['"])svelte\1/gu;
const SERVER_ENTRY = /index-server\.js$/u;
const FIXTURE = fileURLToPath(new URL('./delegation-settings-failure.fixture.svelte.ts', import.meta.url));

/** Bun resolves `svelte` to its server entry; the client one owns `flushSync` and `untrack` as a browser sees them. */
const svelteServerEntry = fileURLToPath(import.meta.resolve('svelte'));
if (!SERVER_ENTRY.test(svelteServerEntry)) {
  throw new Error(`Expected the svelte server entry, got ${svelteServerEntry}.`);
}
const svelteClientEntry = svelteServerEntry.replace(SERVER_ENTRY, 'index-client.js');

/** A relative import of a compiled module: a rune module stays in the namespace, any other loads as itself. */
const importOf = (from: string, specifier: string): string => {
  const target = resolve(dirname(from), specifier);
  const file = target.endsWith('.ts') ? target : `${target}.ts`;
  return RUNE_MODULE.test(file) ? `${NAMESPACE}:${file}` : file;
};

// The page's rune module, its fixture and the retained-failure helper are compiled for the client under
// their own namespace, so `$state` and `$effect` behave as they do in the browser. The namespace gives
// them module instances of their own: another test file of the same `bun test` run may already have
// loaded them as plain TypeScript. Plain modules (the Delegation client) load as themselves.
plugin({
  name: 'delegation settings failure rune modules (client)',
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
          .replace(
            RELATIVE_IMPORT,
            (_match, _quote: string, specifier: string) => `from ${JSON.stringify(importOf(path, specifier))}`,
          ),
        loader: 'js',
      };
    });
  },
});

const { mountDelegationSettingsFailure } = (await import(
  `${NAMESPACE}:${FIXTURE}`
)) as typeof import('./delegation-settings-failure.fixture.svelte');
const { shownDelegationSettingsFailure } = (await import(
  importOf(FIXTURE, './delegation-settings-failure.svelte')
)) as typeof import('./delegation-settings-failure.svelte');

const served: DelegationSettingsLoadFailure = { message: 'The served read failed.', tag: 'EngineUnavailable' };
const browserRefusal = new DelegationSettingsReadError('Unavailable', 'The browser read failed.', { defined: true });
const BROWSER_MESSAGE = 'The browser read failed.';

// The observations Query reports for the settings read, in the order a page meets them.
const firstRead: QueryFailureObservation = { error: null, fetchStatus: 'fetching', status: 'pending' };
const unreadIdle: QueryFailureObservation = { error: null, fetchStatus: 'idle', status: 'pending' };
const answered: QueryFailureObservation = { error: null, fetchStatus: 'idle', status: 'success' };
const reReading: QueryFailureObservation = { error: null, fetchStatus: 'fetching', status: 'success' };
const failedWithoutData: QueryFailureObservation = { error: browserRefusal, fetchStatus: 'idle', status: 'error' };
// A Retry of a read without data: Query clears the error while it asks again.
const retryingWithoutData: QueryFailureObservation = { error: null, fetchStatus: 'fetching', status: 'pending' };
// A read with data keeps its status and error while it asks again.
const failedWithData: QueryFailureObservation = { error: browserRefusal, fetchStatus: 'idle', status: 'error' };
const reReadingAfterFailure: QueryFailureObservation = {
  error: browserRefusal,
  fetchStatus: 'fetching',
  status: 'error',
};

describe('the settings failure the Delegation page shows', () => {
  test.each<[string, Error | null, DelegationSettingsLoadFailure | null, QueryStatus, string | null]>([
    ['the served failure while the browser read is pending', null, served, 'pending', served.message],
    ['nothing once the browser read answered', null, served, 'success', null],
    ['nothing from the server once the browser read failed', null, served, 'error', null],
    ["the browser's defined failure, not the served one", browserRefusal, served, 'error', BROWSER_MESSAGE],
    [
      'fixed text for a browser failure without a settings message',
      new Error('x'),
      null,
      'error',
      'The request did not complete.',
    ],
    ['nothing while a first read without a served failure is pending', null, null, 'pending', null],
  ])('shows %s', (_case, browserFailure, servedFailure, browserStatus, expected) => {
    expect(shownDelegationSettingsFailure({ browserFailure, browserStatus, served: servedFailure })).toBe(expected);
  });
});

describe('the settings failure over the sequence of browser reads', () => {
  test('shows the served failure while the read is pending, and never again once it answered', () => {
    const page = mountDelegationSettingsFailure(served, firstRead);
    expect(page.shown).toBe(served.message);

    page.notify(answered);
    expect(page.shown).toBeNull();

    // The read goes pending again (its query was reset): the served failure stays gone.
    page.notify(firstRead);
    expect(page.shown).toBeNull();
    page.notify(unreadIdle);
    expect(page.shown).toBeNull();
    page.dispose();
  });

  test("shows the browser's failure in place of the served one, through a Retry, and nothing once it answers", () => {
    const page = mountDelegationSettingsFailure(served, firstRead);
    expect(page.shown).toBe(served.message);

    page.notify(failedWithoutData);
    expect(page.shown).toBe(BROWSER_MESSAGE);

    // The Retry clears the query's error while it asks again; the served failure does not come back.
    page.notify(retryingWithoutData);
    expect(page.shown).toBe(BROWSER_MESSAGE);

    page.notify(answered);
    expect(page.shown).toBeNull();
    page.dispose();
  });

  test('drops the served failure for good once the browser read fails, so it never comes back when that read is pending again', () => {
    const page = mountDelegationSettingsFailure(served, firstRead);
    expect(page.shown).toBe(served.message);

    page.notify(failedWithoutData);
    expect(page.shown).toBe(BROWSER_MESSAGE);

    // The read goes back to pending, settled and without an error: nothing is shown, the served failure included.
    page.notify(unreadIdle);
    expect(page.shown).toBeNull();
    page.dispose();
  });

  test('a re-read that fails above the workbench is cleared by a later read that answers, without a Retry', () => {
    const page = mountDelegationSettingsFailure(null, answered);
    expect(page.shown).toBeNull();

    page.notify(reReading);
    expect(page.shown).toBeNull();

    page.notify(failedWithData);
    expect(page.shown).toBe(BROWSER_MESSAGE);

    // A later navigation re-reads the settings (no Retry pressed) and the read answers.
    page.notify(reReadingAfterFailure);
    expect(page.shown).toBe(BROWSER_MESSAGE);
    page.notify(answered);
    expect(page.shown).toBeNull();
    page.dispose();
  });

  test('shows nothing for a first read without a served failure', () => {
    const page = mountDelegationSettingsFailure(null, firstRead);
    expect(page.shown).toBeNull();
    page.notify(answered);
    expect(page.shown).toBeNull();
    page.dispose();
  });
});
