import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, type Plugin, type ServerOptions } from 'vite';
import { shellManagementDestinations } from './src/lib/features/shell/navigation.ts';
import { staticShellAdapter } from './static-app/shell-adapter.ts';
import { resolveSvelteKitVersionName } from './sveltekit-output-paths.ts';
import { webClientModuleManifest } from './vite-client-module-manifest.ts';
import { modulesForTests, withoutModulesForTests } from './vite-test-modules.ts';

/**
 * The same application as files, for the Rust web server: no server render, and the generated API in the place of the
 * RPC of the TypeScript server. `vite.config.ts` stays the build that is in use. It shares no output with this one.
 *
 * `--mode demo` builds the demo, whose report is made up in the browser. It is a build of its own, so that the files of the
 * application have nothing that makes one up, and no address or setting turns one into the other.
 *
 * `--mode e2e` builds the pages that the browser tests open. Their report is made up too, and a test may hold or break
 * parts of it. The server of `e2e/` answers the rest. No other program takes these pages (`ShellDescription`).
 *
 * `bun run dev` serves the same pages from their sources. Their questions go to the web server that it runs beside them, at
 * the address in `AI_USAGE_DEVELOPMENT_API`.
 */

const inThisDirectory = (file: string): string => path.join(import.meta.dirname, file);
/** What another module stands in for. */
const CLIENT = [inThisDirectory('src/lib/rpc/client.ts'), inThisDirectory('static-app/rpc-client.ts')] as const;
const REPORT_OF_THE_DEMO = [
  inThisDirectory('src/lib/features/report/composition/synthetic-report-runtime.ts'),
  inThisDirectory('static-app/demo-report-runtime.ts'),
] as const;
/** Enough to leave every other import alone. What it resolves to decides. */
const REPLACED_IMPORT = /(?:^|\/)(?:client|synthetic-report-runtime)(?:\.ts)?$/u;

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
const documentTemplate = (directory: string): string => {
  const template = path.join(directory, 'app.html');
  const current = readFileSync('src/app.html', 'utf8').replaceAll(' nonce="%sveltekit.nonce%"', '');
  mkdirSync(directory, { recursive: true });
  const document = current
    .replace('%sveltekit.head%', `<title>ai-usage</title>\n    ${FRAGMENT_GUARD}%sveltekit.head%`)
    .replace('<div style="display: contents">', `${OPENING}<div style="display: contents">`);
  writeFileSync(template, document);
  return template;
};

const replacedModules = (replacements: ReadonlyMap<string, string>): Plugin => ({
  enforce: 'pre',
  name: 'ai-usage-replaced-modules',
  resolveId: {
    filter: { id: REPLACED_IMPORT },
    async handler(source, importer, options) {
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return (resolved && replacements.get(resolved.id)) ?? resolved;
    },
  },
});

/**
 * The server of `bun run dev`. The web server judges the questions of the pages by the host and the origin that the browser
 * named, so the proxy leaves both as they are. What a build writes meanwhile is no change of a page.
 */
export const developmentServer = (target: string | undefined): ServerOptions => {
  if (target === undefined) {
    throw new Error('The pages have no web server to ask. Start both with: bun run dev');
  }
  return {
    proxy: { '/api/': { changeOrigin: false, target } },
    watch: { ignored: ['**/.output-build/**', '**/.svelte-kit/**', '**/dist/**', '**/styled-system/**'] },
  };
};

export default defineConfig(({ command, mode }) => {
  const isDemo = mode === 'demo';
  const isForTests = mode === 'e2e';
  const runtimeMode = isDemo || isForTests ? mode : 'live';
  const isServed = command === 'serve';
  const buildName = runtimeMode === 'live' ? 'static' : `static-${runtimeMode}`;
  const name = isServed ? 'static-dev' : buildName;
  const intermediateDirectory = `.svelte-kit/${name}`;
  const demo = isDemo ? { managementPaths: shellManagementDestinations.map(({ href }) => href) } : null;
  return {
    cacheDir: `${intermediateDirectory}/vite`,
    define: { 'import.meta.env.RUNTIME_MODE': JSON.stringify(runtimeMode) },
    plugins: [
      replacedModules(new Map(runtimeMode === 'live' ? [CLIENT] : [CLIENT, REPORT_OF_THE_DEMO])),
      sveltekit({
        adapter: staticShellAdapter({ demo, isForTests, out: `.output-build/${name}` }),
        files: {
          appTemplate: documentTemplate(intermediateDirectory),
          // There is no such file: the hooks of the TypeScript server are not part of these pages.
          hooks: { server: 'static-app/hooks.server' },
          routes: 'static-app/routes',
        },
        outDir: intermediateDirectory,
        version: { name: resolveSvelteKitVersionName(), pollInterval: 0 },
      }),
      webClientModuleManifest({ manifestFile: `${intermediateDirectory}/private/client-modules.json` }),
      isForTests ? modulesForTests() : withoutModulesForTests(),
    ],
    ...(isServed ? { server: developmentServer(process.env.AI_USAGE_DEVELOPMENT_API) } : {}),
  };
});
