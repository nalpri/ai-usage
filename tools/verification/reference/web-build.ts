import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { byCodeUnit, sha256, walkTree } from '../digest';
import { withLease } from '../lease';
import { VerificationRefusal } from '../refusal';
import { hostToolEnvironment, requireCommand } from '../run-command';
import { resolveHostTools } from '../sandbox/host-tools';
import {
  assertDependencies,
  digestReferenceSource,
  isRealDirectory,
  type MaterializeOptions,
  materializeReference,
  type ReferenceTree,
  removeInterruptedBuilds,
  verificationCacheRoot,
  WEB_OUTPUT,
} from './materialize';
import type { ReferencePin } from './pin';

const BUILD_SCRIPT = path.join(import.meta.dir, 'build-web.sh');
const BUILD_TIMEOUT_MS = 240_000;
/** Its own processes end with it, however it ends. It sees no network. */
const ISOLATION = [
  '--user',
  '--map-root-user',
  '--mount',
  '--net',
  '--pid',
  '--fork',
  '--kill-child',
  '--mount-proc',
] as const;
const ADAPTER_MODULE = 'sveltekit/adapter-bun.generated.js';
/** One static file in the table the adapter embeds, with when the build copied it. */
const ASSET_LINE = '["client_asset"';
const EMBEDDED_TIME = /"mtime":\d+/g;
const TRAILING_COMMA = /,$/;

/** The table lists the static files in the order the disk gave them, which no lookup by path depends on. */
const stableAdapterModule = (content: string): string => {
  const lines = content.replaceAll(EMBEDDED_TIME, '"mtime":0').split('\n');
  const assets = lines.filter((line) => line.startsWith(ASSET_LINE));
  // Without its comma, a line and the next one are one expression, whatever their order.
  if (!assets.slice(0, -1).every((line) => line.endsWith(','))) {
    return content;
  }
  const sorted = assets.map((line) => line.replace(TRAILING_COMMA, '')).sort(byCodeUnit);
  return lines.map((line) => (line.startsWith(ASSET_LINE) ? sorted.shift() : line)).join('\n');
};

/** A file as every machine builds it. The bytes of a compressed one depend on the processor, not what it holds. */
export const stableContent = (file: string, content: Buffer): Buffer | string => {
  switch (path.extname(file)) {
    case '.br':
      return brotliDecompressSync(content);
    case '.gz':
      return gunzipSync(content);
    default:
      return file === ADAPTER_MODULE ? stableAdapterModule(content.toString('utf8')) : content;
  }
};

const digestWebOutput = async (directory: string): Promise<string> => {
  const root = path.join(directory, WEB_OUTPUT);
  if (!(await isRealDirectory(root))) {
    throw new VerificationRefusal('reference.web-build-mismatch', 'The web build is not a directory of its own.');
  }
  const lines: string[] = [];
  for (const { kind, path: file } of await walkTree(root)) {
    if (kind === 'directory') {
      continue;
    }
    if (kind !== 'file') {
      throw new VerificationRefusal('reference.web-build-mismatch', `The web build holds a ${kind}: ${file}.`);
    }
    lines.push(`${file}\0${sha256(stableContent(file, await readFile(path.join(root, file))))}`);
  }
  return sha256(lines.sort(byCodeUnit).join('\n'));
};

/** Refuses a copy whose source, installed dependencies or web output differ from the pin. */
export const assertBuilt = async (directory: string, pin: ReferencePin): Promise<void> => {
  await assertDependencies(directory, pin);
  const { sha256: source } = await digestReferenceSource(directory, [WEB_OUTPUT]);
  const output = await digestWebOutput(directory);
  if (source !== pin.sourceSha256 || output !== pin.webBuildSha256) {
    throw new VerificationRefusal(
      'reference.web-build-mismatch',
      `The web build digests to ${output} over source ${source}, not to the pinned ${pin.webBuildSha256}.`,
    );
  }
};

/** Every file apart from its original, sharing storage where the file system can. */
export const copyTree = (from: string, to: string): Promise<string> =>
  requireCommand(
    ['cp', '-a', '--reflink=auto', from, to],
    { cwd: path.dirname(to), env: hostToolEnvironment() },
    'reference.copy-failed',
  );

const buildOutput = async (reference: ReferenceTree, staging: string): Promise<string> => {
  const source = path.join(staging, 'source');
  const mountPoint = path.join(staging, 'mount');
  await copyTree(reference.directory, source);
  await mkdir(mountPoint, { mode: 0o700 });
  // The build names its version after the checked-out revision and reads nothing else from Git.
  await mkdir(path.join(source, '.git', 'objects'), { recursive: true });
  await mkdir(path.join(source, '.git', 'refs'));
  await writeFile(path.join(source, '.git', 'HEAD'), `${reference.pin.commit}\n`);
  const { sh, unshare } = await resolveHostTools();
  await requireCommand(
    [unshare, ...ISOLATION, sh, BUILD_SCRIPT, source, mountPoint, reference.bun, homedir()],
    { cwd: staging, env: hostToolEnvironment(), timeoutMs: BUILD_TIMEOUT_MS },
    'reference.web-build-failed',
  );
  return path.join(source, WEB_OUTPUT);
};

/** The pinned reference with its production web application, built once per cache and verified on every use. */
export const materializeWebReference = async (
  pin: ReferencePin,
  { cacheRoot = verificationCacheRoot(), repository }: MaterializeOptions,
): Promise<ReferenceTree> => {
  const reference = await materializeReference(pin, { cacheRoot, repository });
  const directory = path.join(cacheRoot, 'web', pin.commit);
  const built = { ...reference, directory };
  if (await isRealDirectory(directory)) {
    await assertBuilt(directory, pin);
    return built;
  }
  await mkdir(path.dirname(directory), { mode: 0o700, recursive: true });
  return withLease(directory, 'reference.busy', async () => {
    if (await isRealDirectory(directory)) {
      await assertBuilt(directory, pin);
      return built;
    }
    await removeInterruptedBuilds(directory);
    const staging = await mkdtemp(`${directory}.partial-`);
    try {
      // The output joins an untouched copy: whatever else the build generated stays behind.
      const product = path.join(staging, 'product');
      const output = await buildOutput(reference, staging);
      await copyTree(reference.directory, product);
      await rename(output, path.join(product, WEB_OUTPUT));
      await assertBuilt(product, pin);
      await rename(product, directory);
      return built;
    } finally {
      await rm(staging, { force: true, recursive: true });
    }
  });
};
