import { globSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { webClientModuleManifestAppliesToEnvironment } from './vite-client-module-manifest.ts';

/**
 * Parts of the pages that a browser test opens alone, as `session-anchor.e2e-fixture.ts`. No page imports one. The build
 * for tests gives each an address of its own, `/_app/tests/session-anchor.js`, and shares with it what the pages use.
 */
const FIXTURES = 'src/lib/**/*.{e2e,browser}-fixture.ts';
const FIXTURE_NAME = /\.(?:e2e|browser)-fixture\.ts$/u;
const MODULE_QUERY = /[?#].*$/u;
const webDirectory = import.meta.dirname;

/** What the tests and their server are made of, which no page may hold. */
const testDirectory = path.join(webDirectory, 'e2e') + path.sep;

/** How a test makes the report fail. The pages name it, and only the build for tests keeps it. */
const failureSwitch = path.join(webDirectory, 'static-app/report-failure.ts');

const isForTests = (id: string): boolean => {
  const file = id.replace(MODULE_QUERY, '');
  return FIXTURE_NAME.test(file) || file === failureSwitch || file.startsWith(testDirectory);
};

export const modulesForTests = (): Plugin => ({
  apply: 'build',
  applyToEnvironment: webClientModuleManifestAppliesToEnvironment,
  buildStart() {
    for (const file of globSync(FIXTURES, { cwd: webDirectory }).sort()) {
      this.emitFile({
        fileName: `_app/tests/${path.basename(file).replace(FIXTURE_NAME, '')}.js`,
        id: path.join(webDirectory, file),
        preserveSignature: 'strict',
        type: 'chunk',
      });
    }
  },
  name: 'ai-usage-modules-for-tests',
});

/** Ends the build of the application, and of the demo, when a page holds a module that is there for the tests. */
export const withoutModulesForTests = (): Plugin => ({
  apply: 'build',
  applyToEnvironment: webClientModuleManifestAppliesToEnvironment,
  generateBundle(_options, bundle) {
    const held = Object.values(bundle)
      .flatMap((output) => (output.type === 'chunk' ? output.moduleIds : []))
      .filter(isForTests);
    if (held.length > 0) {
      this.error(`These pages hold modules of the browser tests: ${held.join(', ')}`);
    }
  },
  name: 'ai-usage-without-modules-for-tests',
});
