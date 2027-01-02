import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { scanWebClientModuleManifest } from '../../tools/check-web-client-manifest';
import { createWebClientModuleManifest } from './vite-client-module-manifest';
import { withoutModulesForTests } from './vite-test-modules';

const webDirectory = import.meta.dirname;
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

/** Builds one page that has the module, and gives the directory it is written to. */
const buildPageWith = async (imported: string): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-test-modules-'));
  temporaryDirectories.push(root);
  await writeFile(
    path.join(root, 'page.js'),
    `import * as held from ${JSON.stringify(imported)};\nconsole.log(held);\n`,
  );
  await build({
    build: { rolldownOptions: { input: path.join(root, 'page.js'), output: { entryFileNames: 'page.js' } } },
    configFile: false,
    logLevel: 'silent',
    plugins: [withoutModulesForTests()],
    root,
  });
  return path.join(root, 'dist', 'page.js');
};

describe('the modules of the browser tests', () => {
  for (const held of ['e2e/browser-request-abort-allowance.ts', 'static-app/report-failure.ts']) {
    test(`end the build of pages that hold ${held}`, async () => {
      const file = path.join(webDirectory, held);
      await expect(buildPageWith(file)).rejects.toThrow(`These pages hold modules of the browser tests: ${file}`);
    });
  }

  test('are known by their name too', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-test-modules-'));
    temporaryDirectories.push(directory);
    const fixture = path.join(directory, 'session-anchor.e2e-fixture.ts');
    await writeFile(fixture, "export const title = 'made up';\n");
    await expect(buildPageWith(fixture)).rejects.toThrow(`These pages hold modules of the browser tests: ${fixture}`);
  });

  test('leave a page alone that holds none', async () => {
    const page = await buildPageWith(path.join(webDirectory, 'src/lib/foundation/runtime-mode.ts'));
    expect(await readFile(page, 'utf8')).toContain('parseRuntimeMode');
  });

  test('are named by the check of the pages of the application too, with the report that is made up', () => {
    const made = path.join(webDirectory, 'static-app/demo-report-runtime.ts');
    const manifest = createWebClientModuleManifest(
      {
        'page.js': {
          dynamicImports: [],
          fileName: 'page.js',
          imports: [],
          moduleIds: [made],
          modules: { [made]: {} },
          type: 'chunk',
        },
      },
      webDirectory,
    );
    expect(scanWebClientModuleManifest(manifest).map(({ rule }) => rule)).toEqual(['report of the demo']);
  });
});
