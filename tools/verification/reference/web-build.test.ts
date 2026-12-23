import { describe, expect, test } from 'bun:test';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { stableContent } from './web-build';

const ADAPTER_MODULE = 'sveltekit/adapter-bun.generated.js';
const asset = (name: string, hash: string, mtime: number) =>
  `["client_asset", "${name}", "${name}", {"hash":"${hash}","mtime":${mtime}}]`;
const adapterModule = (...assets: readonly string[]) =>
  Buffer.from(`export const base = "/";\nexport const assets = [\n${assets.join(',\n')}\n];\n`);

const sameBuild = (file: string, left: Buffer, right: Buffer): boolean =>
  Buffer.from(stableContent(file, left)).equals(Buffer.from(stableContent(file, right)));

describe('a built file', () => {
  test('is the same however its content was compressed, and not when the content differs', () => {
    const content = 'const answer = 42;'.repeat(100);
    expect(sameBuild('a.js.gz', gzipSync(content, { level: 1 }), gzipSync(content, { level: 9 }))).toBe(true);
    expect(sameBuild('a.js.gz', gzipSync(content), gzipSync(`${content} `))).toBe(false);
    const quick = { params: { [constants.BROTLI_PARAM_QUALITY]: 1 } };
    expect(sameBuild('a.js.br', brotliCompressSync(content, quick), brotliCompressSync(content))).toBe(true);
    expect(sameBuild('a.js.br', brotliCompressSync(content), brotliCompressSync(`${content} `))).toBe(false);
  });

  test('may list its static files in any order and at any time', () => {
    const built = adapterModule(asset('one.js', 'a', 1), asset('two.js', 'b', 1));
    expect(sameBuild(ADAPTER_MODULE, built, adapterModule(asset('two.js', 'b', 2), asset('one.js', 'a', 2)))).toBe(
      true,
    );
    for (const other of [
      adapterModule(asset('one.js', 'a', 1)),
      adapterModule(asset('one.js', 'b', 1), asset('two.js', 'a', 1)),
      adapterModule(asset('one.js', 'a', 1), asset('two.js', 'b', 1), asset('two.js', 'b', 1)),
    ]) {
      expect(sameBuild(ADAPTER_MODULE, built, other)).toBe(false);
    }
  });

  test('needs the separators that make its table a table', () => {
    const [one, two] = [asset('one.js', 'a', 1), asset('two.js', 'b', 1)];
    const broken = Buffer.from(adapterModule(one, two).toString().replace('},\n'.replace('}', '}]'), '}]\n'));
    expect(sameBuild(ADAPTER_MODULE, adapterModule(one, two), broken)).toBe(false);
  });

  test('is otherwise compared byte for byte', () => {
    expect(sameBuild('index.js', Buffer.from('a\nb'), Buffer.from('b\na'))).toBe(false);
  });
});
