import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  closureAssetGroup,
  initialClosureAssetPaths,
  measureInitialClosure,
  measureInitialStaticClosureBytes,
} from './initial-closure';
import {
  APP_ENTRY_KEY,
  KIT_ENTRY_KEY,
  nodeKey,
  SYNTHETIC_ASSETS,
  writeSyntheticBuild,
} from './synthetic-build.fixture';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

const syntheticAppDir = async (): Promise<string> => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-initial-closure-'));
  temporaryDirectories.push(directory);
  const appDir = path.join(directory, 'web');
  await writeSyntheticBuild(appDir);
  return appDir;
};

const gzipLevel9 = (body: string): number => gzipSync(Buffer.from(body), { level: 9 }).byteLength;

describe('initial closure measurement', () => {
  test('walks the report route closure and leaves lazy nodes out', async () => {
    const appDir = await syntheticAppDir();

    expect(initialClosureAssetPaths(appDir)).toEqual(Object.keys(SYNTHETIC_ASSETS).sort());
  });

  test('sums gzip level 9 per asset and names each asset by a hash-free group', async () => {
    const appDir = await syntheticAppDir();
    const measurement = measureInitialClosure(appDir);
    const expectedGzip = Object.values(SYNTHETIC_ASSETS).reduce((total, body) => total + gzipLevel9(body), 0);

    expect(measurement.assetCount).toBe(6);
    expect(measurement.gzipBytes).toBe(expectedGzip);
    expect(measurement.rawBytes).toBe(Object.values(SYNTHETIC_ASSETS).reduce((total, body) => total + body.length, 0));
    expect(measurement.assets.map(({ file, group, gzipBytes }) => ({ file, group, gzipBytes }))).toEqual(
      Object.entries(SYNTHETIC_ASSETS)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([file, body]) => ({
          file,
          group: {
            '_app/immutable/assets/0.AbCd1234.css': '_app/immutable/assets/0.css',
            '_app/immutable/chunks/Qw3rTy_9.js': 'chunk navigation',
            '_app/immutable/entry/app.ZyXw9876.js': APP_ENTRY_KEY,
            '_app/immutable/entry/start.Mn0pQr12.js': KIT_ENTRY_KEY,
            '_app/immutable/nodes/0.Gh5jKl67.js': nodeKey(0),
            '_app/immutable/nodes/2.St8uVw90.js': nodeKey(2),
          }[file],
          gzipBytes: gzipLevel9(body),
        })),
    );
    expect(measureInitialStaticClosureBytes(appDir)).toEqual({
      assetCount: measurement.assetCount,
      brotliBytes: measurement.brotliBytes,
      gzipBytes: measurement.gzipBytes,
      rawBytes: measurement.rawBytes,
    });
  });

  test('resolves a relative app directory before reading the route manifest', async () => {
    const appDir = await syntheticAppDir();
    const relative = path.relative(process.cwd(), appDir);

    expect(measureInitialClosure(relative).gzipBytes).toBe(measureInitialClosure(appDir).gzipBytes);
  });

  test('throws with the path when the client manifest is missing', async () => {
    const appDir = await syntheticAppDir();
    await rm(path.join(appDir, '.svelte-kit/build/output/client'), { force: true, recursive: true });

    expect(() => measureInitialClosure(appDir)).toThrow(
      path.join(appDir, '.svelte-kit/build/output/client/.vite/manifest.json'),
    );
  });

  test('throws with the path when a closure asset is missing', async () => {
    const appDir = await syntheticAppDir();
    await rm(path.join(appDir, '.output-build/sveltekit/client/_app/immutable/nodes/2.St8uVw90.js'));

    expect(() => measureInitialClosure(appDir)).toThrow('_app/immutable/nodes/2.St8uVw90.js');
  });

  test('strips the content hash from keys and stylesheets and keeps readable names', () => {
    expect(closureAssetGroup('_index.AbCd1234.js', 'index')).toBe('_index.js');
    expect(closureAssetGroup('_AbCd-234.js', 'panel')).toBe('chunk panel');
    expect(closureAssetGroup('_AbCd-234.js', undefined)).toBe('_AbCd-234.js');
    expect(closureAssetGroup('_app/immutable/assets/0.Zz_9yY8x.css', undefined)).toBe('_app/immutable/assets/0.css');
    expect(closureAssetGroup(nodeKey(2), 'nodes/2')).toBe(nodeKey(2));
  });
});
