import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** A synthetic emitted build for the closure tests: the files the measurement reads, and nothing else. */
export const KIT_ENTRY_KEY = '../../node_modules/@sveltejs/kit/src/runtime/client/entry.js';
export const APP_ENTRY_KEY = '.svelte-kit/build/generated/build/client-optimized/app.js';
export const nodeKey = (node: number): string => `.svelte-kit/build/generated/build/client-optimized/nodes/${node}.js`;

/** The bytes of each emitted asset: distinct, and compressible enough that gzip changes the size. */
export const SYNTHETIC_ASSETS: Readonly<Record<string, string>> = {
  '_app/immutable/assets/0.AbCd1234.css': ':root{--colors-canvas:#fff}'.repeat(40),
  '_app/immutable/chunks/Qw3rTy_9.js': 'export const shared = "shared chunk";\n'.repeat(30),
  '_app/immutable/entry/app.ZyXw9876.js': 'export const app = 1;\n'.repeat(20),
  '_app/immutable/entry/start.Mn0pQr12.js': 'export const start = 1;\n'.repeat(10),
  '_app/immutable/nodes/0.Gh5jKl67.js': 'export const layout = "layout";\n'.repeat(25),
  '_app/immutable/nodes/2.St8uVw90.js': 'export const page = "page";\n'.repeat(50),
};

/**
 * A minimal emitted build: the report route has layout 0 and page 2, a shared chunk named by
 * Rollup, a stylesheet, and a lazy page 1 that must stay outside the closure.
 */
export const writeSyntheticBuild = async (appDir: string): Promise<void> => {
  const manifest = {
    [APP_ENTRY_KEY]: {
      dynamicImports: [nodeKey(0), nodeKey(1), nodeKey(2)],
      file: '_app/immutable/entry/app.ZyXw9876.js',
      imports: ['_Qw3rTy_9.js'],
      name: 'entry/app',
    },
    [KIT_ENTRY_KEY]: { file: '_app/immutable/entry/start.Mn0pQr12.js', imports: ['_Qw3rTy_9.js'] },
    '_Qw3rTy_9.js': { file: '_app/immutable/chunks/Qw3rTy_9.js', name: 'navigation' },
    [nodeKey(0)]: {
      css: ['_app/immutable/assets/0.AbCd1234.css'],
      file: '_app/immutable/nodes/0.Gh5jKl67.js',
      imports: ['_Qw3rTy_9.js'],
    },
    [nodeKey(1)]: { file: '_app/immutable/nodes/1.Lazy0000.js' },
    [nodeKey(2)]: { file: '_app/immutable/nodes/2.St8uVw90.js', imports: ['_Qw3rTy_9.js'] },
  };
  const clientManifestDir = path.join(appDir, '.svelte-kit/build/output/client/.vite');
  const serverDir = path.join(appDir, '.svelte-kit/build/output/server');
  await mkdir(clientManifestDir, { recursive: true });
  await mkdir(serverDir, { recursive: true });
  await writeFile(path.join(clientManifestDir, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(
    path.join(serverDir, 'manifest-full.js'),
    "export const manifest = { routes: [{ id: '/', page: { layouts: [0], leaf: 2 } }, { id: '/other', page: { layouts: [0], leaf: 1 } }] };\n",
  );
  for (const [assetPath, body] of Object.entries(SYNTHETIC_ASSETS)) {
    const assetFile = path.join(appDir, '.output-build/sveltekit/client', assetPath);
    await mkdir(path.dirname(assetFile), { recursive: true });
    await writeFile(assetFile, body);
  }
};
