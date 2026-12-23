import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { byCodeUnit, sha256, walkTree } from '../digest';
import { withLease } from '../lease';
import { VerificationRefusal } from '../refusal';
import { hostToolEnvironment, requireCommand } from '../run-command';
import { resolveHostTools } from '../sandbox/host-tools';
import {
  assertDependencies,
  digestReferenceSource,
  directoryExists,
  type MaterializeOptions,
  materializeReference,
  type ReferenceTree,
  verificationCacheRoot,
  WEB_OUTPUT,
} from './materialize';
import type { ReferencePin } from './pin';

const BUILD_SCRIPT = path.join(import.meta.dir, 'build-web.sh');
const BUILD_TIMEOUT_MS = 240_000;
/** The adapter embeds the modification time of every static file, which is when the build copied it. */
const EMBEDDED_TIME = /"mtime":\d+/g;
const ADAPTER_MODULE = 'sveltekit/adapter-bun.generated.js';

const digestWebOutput = async (directory: string): Promise<string> => {
  const root = path.join(directory, WEB_OUTPUT);
  const lines: string[] = [];
  for (const { kind, path: file } of await walkTree(root)) {
    if (kind === 'directory') {
      continue;
    }
    if (kind !== 'file') {
      throw new VerificationRefusal('reference.web-build-mismatch', `The web build holds a ${kind}: ${file}.`);
    }
    const content = await readFile(path.join(root, file));
    const stable = file === ADAPTER_MODULE ? content.toString('utf8').replaceAll(EMBEDDED_TIME, '"mtime":0') : content;
    lines.push(`${file}\0${sha256(stable)}`);
  }
  return sha256(lines.sort(byCodeUnit).join('\n'));
};

/** Refuses a copy whose source, installed dependencies or web output differ from the pin. */
export const assertBuilt = async (directory: string, pin: ReferencePin): Promise<void> => {
  await assertDependencies(directory, pin);
  const { sha256: source } = await digestReferenceSource(directory);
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
    [unshare, '--user', '--map-root-user', '--mount', '--net', sh, BUILD_SCRIPT, source, mountPoint, reference.bun],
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
  if (await directoryExists(directory)) {
    await assertBuilt(directory, pin);
    return built;
  }
  await mkdir(path.dirname(directory), { mode: 0o700, recursive: true });
  return withLease(directory, 'reference.busy', async () => {
    if (await directoryExists(directory)) {
      await assertBuilt(directory, pin);
      return built;
    }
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
