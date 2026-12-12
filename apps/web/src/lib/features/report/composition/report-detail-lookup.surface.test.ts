import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import { enrichSessionPresentationRow } from '@ai-usage/report-core/session-query';
import { plugin } from 'bun';
import { compile, compileModule } from 'svelte/compiler';
import { syntheticSessionRow } from '../../sessions/table/session-table.fixtures';

const NAMESPACE = 'report-detail-lookup-client';
const NAMESPACED = new RegExp(`^${NAMESPACE}:`, 'u');
const ANY_PATH = /.*/u;
const FIXTURE = fileURLToPath(new URL('./report-detail-lookup.fixture.svelte.ts', import.meta.url));
const IMPORT_FROM = /from\s*(['"])([^'"]+)\1/gu;
const SERVER_ENTRY = /index-server\.js$/u;
const SVELTE_QUERY = `${NAMESPACE}:svelte-query`;

/** Bun resolves `svelte` to its server entry; the client one owns `flushSync` as a browser sees it. */
const svelteServerEntry = fileURLToPath(import.meta.resolve('svelte'));
if (!SERVER_ENTRY.test(svelteServerEntry)) {
  throw new Error(`Expected the svelte server entry, got ${svelteServerEntry}.`);
}
const svelteClientEntry = svelteServerEntry.replace(SERVER_ENTRY, 'index-client.js');
const svelteReactivityClientEntry = path.join(path.dirname(svelteClientEntry), 'reactivity', 'index-client.js');
const svelteQueryDist = path.dirname(fileURLToPath(import.meta.resolve('@tanstack/svelte-query')));

/** Where a namespaced module's import goes: client Svelte, client svelte-query, or a namespaced module. */
const rewriteImport = (file: string, specifier: string): string => {
  if (specifier === 'svelte') {
    return svelteClientEntry;
  }
  if (specifier === 'svelte/reactivity') {
    return svelteReactivityClientEntry;
  }
  if (specifier === '@tanstack/svelte-query') {
    return SVELTE_QUERY;
  }
  if (!specifier.startsWith('.')) {
    return specifier;
  }
  const resolved = path.resolve(path.dirname(file), specifier);
  if (file.startsWith(svelteQueryDist)) {
    return `${NAMESPACE}:${resolved}`;
  }
  if (resolved.endsWith('.svelte') && existsSync(`${resolved}.ts`)) {
    return `${NAMESPACE}:${resolved}.ts`;
  }
  if (resolved.endsWith('.svelte') && existsSync(resolved)) {
    return `${NAMESPACE}:${resolved}`;
  }
  return existsSync(`${resolved}.ts`) ? `${resolved}.ts` : resolved;
};

const compiled = async (file: string): Promise<string> => {
  const source = await Bun.file(file).text();
  if (file.endsWith('.svelte')) {
    return compile(source, { filename: file, generate: 'client' }).js.code;
  }
  const script = file.endsWith('.ts') ? new Bun.Transpiler({ loader: 'ts' }).transformSync(source) : source;
  return file.endsWith('.svelte.ts') || file.endsWith('.svelte.js')
    ? compileModule(script, { filename: file, generate: 'client' }).js.code
    : script;
};

// The fixture, the detail lookup, every rune module and component they reach, and the svelte-query
// pieces the lookup uses are compiled for the client under their own namespace, so `$state`, `$derived`,
// `$effect` and `createQuery` behave as they do in the browser.
plugin({
  name: 'report detail lookup rune modules (client)',
  setup(build) {
    build.onResolve({ filter: NAMESPACED }, ({ path: specifier }) => ({
      namespace: NAMESPACE,
      path: specifier.slice(NAMESPACE.length + 1),
    }));
    build.onLoad({ filter: ANY_PATH, namespace: NAMESPACE }, async ({ path: file }) => {
      if (file === 'svelte-query') {
        return {
          contents: [
            `export { createQuery } from ${JSON.stringify(`${NAMESPACE}:${path.join(svelteQueryDist, 'createQuery.js')}`)};`,
            `export { setQueryClientContext } from ${JSON.stringify(`${NAMESPACE}:${path.join(svelteQueryDist, 'context.js')}`)};`,
          ].join('\n'),
          loader: 'js',
        };
      }
      return {
        contents: (await compiled(file)).replace(
          IMPORT_FROM,
          (_match, _quote: string, specifier: string) => `from ${JSON.stringify(rewriteImport(file, specifier))}`,
        ),
        loader: 'js',
      };
    });
  },
});

const { mountReportDetailLookup } = (await import(
  `${NAMESPACE}:${FIXTURE}`
)) as typeof import('./report-detail-lookup.fixture.svelte');

// One session at three revisions: it keeps running and is retitled, so its row identity moves each time.
const original = syntheticSessionRow(0);
const at = (label: string): ReturnType<typeof enrichSessionPresentationRow> => {
  const serialized: SerializedRow = { ...original, name: label, sessionLabel: label };
  return enrichSessionPresentationRow(serialized);
};
const first = at('Synthetic session 0');
const second = at('Synthetic session 0, renamed');
const third = at('Synthetic session 0, renamed again');
const rows = { 'revision-1': [first], 'revision-2': [second], 'revision-3': [third] };

// The lookup reads `location` once to know it runs in a browser.
const hadLocation = 'location' in globalThis;
beforeAll(() => {
  if (!hadLocation) {
    Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('http://127.0.0.1/') });
  }
});
afterAll(() => {
  if (!hadLocation) {
    Reflect.deleteProperty(globalThis, 'location');
  }
});

describe('a live destination detail lookup across revisions', () => {
  test('the identities differ at each revision', () => {
    expect(new Set([first.rowId, second.rowId, third.rowId]).size).toBe(3);
  });

  test('follows a session the reader opened when its old link comes back at a newer revision', async () => {
    const detail = mountReportDetailLookup({ rows });
    try {
      detail.serve('revision-1');
      await detail.open(first.rowId);
      expect(detail.view).toEqual({ identityKnown: false, kind: 'open', rowId: first.rowId });

      // The detail holds its revision while it is open, so a newer one is served once it is closed; the
      // reader then comes back to the old link through history.
      detail.close();
      detail.serve('revision-2');
      await detail.open(first.rowId);

      expect(detail.replaced).toEqual([{ kind: 'session', rowId: second.rowId }]);
      expect(detail.view).toEqual({ identityKnown: false, kind: 'open', rowId: second.rowId });
      expect(detail.asked.filter((request) => request.source !== undefined)).toEqual([
        {
          revision: 'revision-2',
          rowId: first.rowId,
          source: { harness: first.harness, machineId: 'synthetic-machine', sourceSessionId: 'synthetic-0' },
        },
      ]);
    } finally {
      detail.dispose();
    }
  });

  test('follows it again from the identity it followed, before the exact lookup of that identity answers', async () => {
    // The exact lookup of the followed identity never answers: the detail opened from the re-resolved row.
    const detail = mountReportDetailLookup({ held: [{ revision: 'revision-2', rowId: second.rowId }], rows });
    try {
      detail.serve('revision-1');
      await detail.open(first.rowId);
      detail.close();
      detail.serve('revision-2');
      await detail.open(first.rowId);
      expect(detail.view).toEqual({ identityKnown: false, kind: 'open', rowId: second.rowId });

      detail.close();
      detail.serve('revision-3');
      await detail.open(second.rowId);

      expect(detail.replaced).toEqual([
        { kind: 'session', rowId: second.rowId },
        { kind: 'session', rowId: third.rowId },
      ]);
      expect(detail.view).toEqual({ identityKnown: false, kind: 'open', rowId: third.rowId });
    } finally {
      detail.dispose();
    }
  });

  test('a link the reader never opened stays missing, and says its identity is unknown', async () => {
    const detail = mountReportDetailLookup({ rows });
    try {
      detail.serve('revision-2');
      await detail.open(first.rowId);
      expect(detail.view).toEqual({ identityKnown: false, kind: 'missing', rowId: null });
      expect(detail.replaced).toEqual([]);
      expect(detail.asked.every((request) => request.source === undefined)).toBe(true);
    } finally {
      detail.dispose();
    }
  });
});
