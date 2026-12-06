import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { isRecord } from '@ai-usage/report-core/datasets';

const LEADING_SLASH_PATTERN = /^\/+/;
const ROUTE_GROUP_PATTERN = /\/\([^/]+\)/g;
/** Vite's 8-character content hash before the extension: differs between two builds of one chunk. */
const CONTENT_HASH_PATTERN = /\.[\w-]{8}(?=\.(?:js|css)$)/;
/** Vite's key for a shared chunk with no source module of its own: an underscore and the file name. */
const HASH_ONLY_CHUNK_KEY_PATTERN = /^_[\w-]{8}\.js$/;
const CLIENT_MANIFEST_PATH = '.svelte-kit/build/output/client/.vite/manifest.json';
const CLIENT_PUBLIC_DIRECTORY = '.output-build/sveltekit/client';
const requireGeneratedManifest = createRequire(import.meta.url);

export interface ClientManifestEntry {
  readonly css?: readonly string[];
  readonly file: string;
  readonly imports?: readonly string[];
  /** Rollup's chunk name: the only readable handle on a shared chunk, whose key and file are its hash. */
  readonly name?: string;
}

/** Route groups can move the report into a layout and renumber every generated node. */
export const reportRouteClientEntryKeys = (appDir: string): readonly string[] => {
  // A relative path without `./` would reach `require` as a bare module name.
  const manifestPath = path.join(path.resolve(appDir), '.svelte-kit/build/output/server/manifest-full.js');
  if (!existsSync(manifestPath)) {
    throw new Error(`Expected the generated SvelteKit route manifest at ${manifestPath}`);
  }
  const generated: unknown = requireGeneratedManifest(manifestPath);
  // SvelteKit 3 flattened the manifest: `routes` moved from `manifest._` to the manifest itself.
  const manifest = isRecord(generated) ? generated.manifest : undefined;
  if (!(isRecord(manifest) && Array.isArray(manifest.routes))) {
    throw new Error('Expected the generated SvelteKit manifest to expose routes');
  }
  const matches = manifest.routes.filter(
    (candidate: unknown) =>
      isRecord(candidate) &&
      typeof candidate.id === 'string' &&
      (candidate.id.replace(ROUTE_GROUP_PATTERN, '') || '/') === '/',
  );
  const route: unknown = matches[0];
  const page = isRecord(route) ? route.page : undefined;
  if (!(matches.length === 1 && isRecord(page) && Array.isArray(page.layouts))) {
    throw new Error('Expected exactly one generated report route with layout and page nodes');
  }
  const nodes: unknown[] = [...page.layouts.filter((node: unknown) => node !== undefined && node !== null), page.leaf];
  if (!nodes.every((node) => typeof node === 'number' && Number.isSafeInteger(node) && node >= 0)) {
    throw new Error('Expected report route nodes to have valid generated indexes');
  }
  return [...new Set(nodes)].map((node) => `.svelte-kit/build/generated/build/client-optimized/nodes/${node}.js`);
};

const optionalStringArray = (value: unknown, label: string): readonly string[] | undefined => {
  if (value === undefined) {
    return;
  }
  if (!(Array.isArray(value) && value.every((entry) => typeof entry === 'string'))) {
    throw new Error(`Expected ${label} to be an array of strings`);
  }
  return value;
};

const parseClientManifest = (value: unknown): ReadonlyMap<string, ClientManifestEntry> => {
  if (!isRecord(value)) {
    throw new Error('Expected the SvelteKit client manifest to be an object');
  }
  const entries = new Map<string, ClientManifestEntry>();
  for (const [key, candidate] of Object.entries(value)) {
    if (!(isRecord(candidate) && typeof candidate.file === 'string')) {
      throw new Error(`Expected the SvelteKit client manifest entry ${key} to expose a file`);
    }
    const css = optionalStringArray(candidate.css, `${key}.css`);
    const imports = optionalStringArray(candidate.imports, `${key}.imports`);
    if (!(candidate.name === undefined || typeof candidate.name === 'string')) {
      throw new Error(`Expected the SvelteKit client manifest entry ${key} to name its chunk with a string`);
    }
    entries.set(key, {
      ...(css === undefined ? {} : { css }),
      file: candidate.file,
      ...(imports === undefined ? {} : { imports }),
      ...(candidate.name === undefined ? {} : { name: candidate.name }),
    });
  }
  return entries;
};

/** The whole emitted client manifest, keyed by source module; it reads a build and never produces one. */
export const readClientManifest = (appDir: string): ReadonlyMap<string, ClientManifestEntry> => {
  const manifestPath = path.join(path.resolve(appDir), CLIENT_MANIFEST_PATH);
  if (!existsSync(manifestPath)) {
    throw new Error(`Expected the SvelteKit client manifest at ${manifestPath}. Run \`bun run build\` first.`);
  }
  return parseClientManifest(JSON.parse(readFileSync(manifestPath, 'utf8')));
};

export interface InitialStaticClosureBytes {
  readonly assetCount: number;
  readonly brotliBytes: number;
  readonly gzipBytes: number;
  readonly rawBytes: number;
}

export interface InitialClosureAsset {
  readonly brotliBytes: number;
  readonly file: string;
  /** The manifest key, or the CSS file path, with the content hash removed: stable across builds. */
  readonly group: string;
  readonly gzipBytes: number;
  readonly rawBytes: number;
}

export interface InitialClosureMeasurement extends InitialStaticClosureBytes {
  readonly assets: readonly InitialClosureAsset[];
}

/**
 * What the browser downloads before the report can paint: the SvelteKit client runtime, the app
 * entry and all layouts/page nodes for the report route, with every static import and stylesheet
 * they pull in. Anything behind a dynamic import or on another route is outside this closure.
 * Returns each asset file with its group (see `closureAssetGroup`).
 */
const walkInitialClosure = (appDir: string): ReadonlyMap<string, string> => {
  const manifest = readClientManifest(appDir);
  const pending = [
    '../../node_modules/@sveltejs/kit/src/runtime/client/entry.js',
    '.svelte-kit/build/generated/build/client-optimized/app.js',
    ...reportRouteClientEntryKeys(appDir),
  ];
  const visited = new Set<string>();
  const assets = new Map<string, string>();
  while (pending.length > 0) {
    const key = pending.pop();
    if (!key || visited.has(key)) {
      continue;
    }
    visited.add(key);
    const entry = manifest.get(key);
    if (!entry) {
      throw new Error(`Expected the SvelteKit client manifest to include ${key}`);
    }
    const group = closureAssetGroup(key, entry.name);
    const previous = assets.get(entry.file);
    if (previous === undefined || group < previous) {
      assets.set(entry.file, group);
    }
    for (const css of entry.css ?? []) {
      assets.set(css, closureAssetGroup(css, undefined));
    }
    pending.push(...(entry.imports ?? []));
  }
  return assets;
};

export const initialClosureAssetPaths = (appDir: string): string[] => [...walkInitialClosure(appDir).keys()].sort();

export const readClosureAsset = (appDir: string, assetPath: string): Buffer => {
  const assetFile = path.join(
    path.resolve(appDir),
    CLIENT_PUBLIC_DIRECTORY,
    assetPath.replace(LEADING_SLASH_PATTERN, ''),
  );
  if (!existsSync(assetFile)) {
    throw new Error(`Expected the initial client asset to exist: ${assetFile}`);
  }
  return readFileSync(assetFile);
};

/**
 * A name for an asset that survives a rebuild, so two builds can be compared chunk by chunk: the
 * manifest key or CSS path with its content hash removed. Vite keys a shared chunk `_<hash>.js`,
 * with nothing readable left once the hash goes, so a key that is only a hash takes Rollup's chunk
 * name instead. Two assets can share a group; their bytes are then summed.
 */
export const closureAssetGroup = (keyOrCssPath: string, chunkName: string | undefined): string => {
  if (chunkName !== undefined && HASH_ONLY_CHUNK_KEY_PATTERN.test(keyOrCssPath)) {
    return `chunk ${chunkName}`;
  }
  return keyOrCssPath.replace(CONTENT_HASH_PATTERN, '');
};

/**
 * Gzip level 9 per asset, summed, not over the concatenation: that is what the browser fetches,
 * and it keeps the cost of chunk splitting visible. Identical bytes carved into separate chunks
 * compress worse than merged, so the closure can grow without a line of new code shipping.
 */
export const measureInitialClosure = (appDir: string): InitialClosureMeasurement => {
  const closure = walkInitialClosure(appDir);
  const assets = [...closure.keys()].sort().map((file): InitialClosureAsset => {
    const body = readClosureAsset(appDir, file);
    return {
      brotliBytes: brotliCompressSync(body).byteLength,
      file,
      group: closure.get(file) ?? file,
      gzipBytes: gzipSync(body, { level: 9 }).byteLength,
      rawBytes: body.byteLength,
    };
  });
  const sum = (field: 'brotliBytes' | 'gzipBytes' | 'rawBytes'): number =>
    assets.reduce((total, asset) => total + asset[field], 0);
  return {
    assetCount: assets.length,
    assets,
    brotliBytes: sum('brotliBytes'),
    gzipBytes: sum('gzipBytes'),
    rawBytes: sum('rawBytes'),
  };
};

export const measureInitialStaticClosureBytes = (
  appDir = path.resolve(import.meta.dirname, '..'),
): InitialStaticClosureBytes => {
  const { assetCount, brotliBytes, gzipBytes, rawBytes } = measureInitialClosure(appDir);
  return { assetCount, brotliBytes, gzipBytes, rawBytes };
};
