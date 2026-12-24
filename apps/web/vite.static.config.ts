import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, type Plugin } from 'vite';
import { staticShellAdapter } from './static-app/shell-adapter.ts';
import { resolveSvelteKitVersionName } from './sveltekit-output-paths.ts';
import { webClientModuleManifest } from './vite-client-module-manifest.ts';

/**
 * The same application as files, for the Rust web server: no server render, and the generated API in the place of the
 * RPC of the TypeScript server. `vite.config.ts` stays the build that is in use. It shares no output with this one.
 */
const INTERMEDIATE_DIRECTORY = '.svelte-kit/static';

const CURRENT_CLIENT = path.join(import.meta.dirname, 'src/lib/rpc/client.ts');
/** Enough to leave every other import alone. What it resolves to decides. */
const CLIENT_IMPORT = /(?:^|\/)client(?:\.ts)?$/u;
const STATIC_CLIENT = path.join(import.meta.dirname, 'static-app/rpc-client.ts');

/**
 * A page that the browser starts by itself reads the fragment of its address, and one that cannot be decoded stops the
 * router. A page that comes rendered from the server does not read it. Such a fragment names nothing, so it is left out.
 */
const FRAGMENT_GUARD = `<script>
      try {
        decodeURIComponent(location.hash);
      } catch {
        history.replaceState(history.state, '', location.pathname + location.search);
      }
    </script>
    `;

/**
 * What a reader sees until the first page is there, which waits for its answers. The root layout takes it away.
 *
 * - A page that comes soon is not announced by a word that only flashes. The wait is a delay, which the stylesheet leaves
 *   as it is for a reader who wants less motion.
 * - It takes no place in the page: a list that is shown measures how far down it begins before the text is hidden.
 * - The router hears Back and Forward from the end of its first navigation on. Before that, the entry that the reader went
 *   to is opened by the browser. The router would write the address that it began with over it.
 * - A script that does not come leaves no page to wait for, and neither does a browser without scripts.
 */
const OPENING = `<style>
      .opening {
        display: grid;
        inset: 0;
        place-items: center;
        position: fixed;
      }
      #opening {
        animation: opening 1ms 400ms backwards;
      }
      #opening[hidden] {
        display: none;
      }
      @keyframes opening {
        from {
          visibility: hidden;
        }
      }
    </style>
    <p class="opening" id="opening" role="status">Loading ai-usage…</p>
    <script>
      {
        const opening = document.getElementById('opening');
        addEventListener('popstate', () => {
          if (opening.isConnected) {
            location.reload();
          }
        });
        addEventListener('unhandledrejection', () => {
          opening.textContent = 'ai-usage could not be loaded. Load the page again.';
        });
      }
    </script>
    <noscript>
      <style>
        #opening {
          display: none;
        }
      </style>
      <p class="opening">ai-usage needs JavaScript to show its pages. Allow it, then load the page again.</p>
    </noscript>
    `;

/** The document of the current application without the nonce, which SvelteKit refuses in a page that it writes once. */
const documentTemplate = (): string => {
  const template = path.join(INTERMEDIATE_DIRECTORY, 'app.html');
  const current = readFileSync('src/app.html', 'utf8').replaceAll(' nonce="%sveltekit.nonce%"', '');
  mkdirSync(INTERMEDIATE_DIRECTORY, { recursive: true });
  const document = current
    .replace('%sveltekit.head%', `<title>ai-usage</title>\n    ${FRAGMENT_GUARD}%sveltekit.head%`)
    .replace('<div style="display: contents">', `${OPENING}<div style="display: contents">`);
  writeFileSync(template, document);
  return template;
};

const generatedApiClient = (): Plugin => ({
  enforce: 'pre',
  name: 'ai-usage-generated-api-client',
  resolveId: {
    filter: { id: CLIENT_IMPORT },
    async handler(source, importer, options) {
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved?.id === CURRENT_CLIENT ? STATIC_CLIENT : resolved;
    },
  },
});

export default defineConfig({
  cacheDir: `${INTERMEDIATE_DIRECTORY}/vite`,
  plugins: [
    generatedApiClient(),
    sveltekit({
      adapter: staticShellAdapter({ out: '.output-build/static' }),
      files: {
        appTemplate: documentTemplate(),
        // There is no such file: the hooks of the TypeScript server are not part of these pages.
        hooks: { server: 'static-app/hooks.server' },
        routes: 'static-app/routes',
      },
      outDir: INTERMEDIATE_DIRECTORY,
      version: { name: resolveSvelteKitVersionName(), pollInterval: 0 },
    }),
    webClientModuleManifest({ manifestFile: `${INTERMEDIATE_DIRECTORY}/private/client-modules.json` }),
  ],
});
