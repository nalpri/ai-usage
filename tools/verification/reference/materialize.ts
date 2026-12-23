import { mkdir, mkdtemp, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { Schema } from 'effect';
import { readRecordFile } from '../decode';
import { digestTree, sha256 } from '../digest';
import { errorCode, VerificationRefusal } from '../refusal';
import { hostToolEnvironment, requireCommand } from '../run-command';
import { resolvePinnedBun } from '../toolchain';
import { assertPinnedCommit, assertSupportedPlatform, type ReferencePin } from './pin';

export const CACHE_VARIABLE = 'AI_USAGE_VERIFICATION_CACHE';

const GENERATED_DIRECTORY = /(?:^|\/)(?:node_modules|styled-system|\.svelte-kit|\.output-build|\.turbo)$/;
const INSTALL_TIMEOUT_MS = 300_000;

const DependencyReceipt = Schema.Struct({
  bun: Schema.String,
  commit: Schema.String,
  entries: Schema.Int,
  platform: Schema.String,
  sha256: Schema.String,
  version: Schema.Literal(1),
});

export interface ReferenceTree {
  readonly bun: string;
  readonly dependencySha256: string;
  readonly directory: string;
  readonly pin: ReferencePin;
}

export interface MaterializeOptions {
  readonly cacheRoot?: string;
  /** A clone holding the pinned commit. Its working tree is never read. */
  readonly repository: string;
}

export const verificationCacheRoot = (): string => {
  const configured = process.env[CACHE_VARIABLE];
  if (configured === undefined || configured === '') {
    return path.join(homedir(), '.cache', 'ai-usage-verification');
  }
  if (!path.isAbsolute(configured)) {
    throw new VerificationRefusal('environment.invalid-cache', `${CACHE_VARIABLE} must be an absolute path.`);
  }
  return configured;
};

export const isGeneratedPath = (relativePath: string): boolean => GENERATED_DIRECTORY.test(relativePath);

const isGitMetadata = (relativePath: string): boolean => relativePath === '.git';

export const digestReferenceSource = (directory: string) =>
  digestTree(directory, (relativePath) => isGeneratedPath(relativePath) || isGitMetadata(relativePath));

const digestDependencies = (directory: string) => digestTree(path.join(directory, 'node_modules'));

const exportCommit = async (repository: string, commit: string, destination: string): Promise<void> => {
  const archive = `${destination}.tar`;
  await mkdir(destination, { mode: 0o700, recursive: true });
  const env = hostToolEnvironment();
  await requireCommand(
    ['git', '-C', repository, 'archive', '--format=tar', `--output=${archive}`, commit],
    { cwd: repository, env },
    'reference.commit-unavailable',
  );
  await requireCommand(
    ['tar', '-xf', archive, '-C', destination],
    { cwd: destination, env },
    'reference.export-failed',
  );
  await rm(archive);
};

const assertSource = async (directory: string, pin: ReferencePin): Promise<void> => {
  const { sha256: actual } = await digestReferenceSource(directory);
  if (actual !== pin.sourceSha256) {
    throw new VerificationRefusal(
      'reference.source-mismatch',
      `The materialized source digests to ${actual}, not the pinned ${pin.sourceSha256}.`,
    );
  }
  for (const [lock, expected] of Object.entries(pin.locks)) {
    if (sha256(await readFile(path.join(directory, lock))) !== expected) {
      throw new VerificationRefusal('reference.lock-mismatch', `${lock} does not match the pinned digest.`);
    }
  }
};

const referenceDirectory = (cacheRoot: string, commit: string): string => path.join(cacheRoot, 'reference', commit);

const dependencyReceiptPath = (directory: string): string => `${directory}.dependencies.json`;

const directoryExists = async (directory: string): Promise<boolean> => {
  try {
    return (await stat(directory)).isDirectory();
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return false;
    }
    throw error;
  }
};

/** Export the pinned commit from Git objects. The caller's working tree, index and branch play no part. */
export const exportReferenceSource = async (
  pin: ReferencePin,
  repository: string,
  destination: string,
): Promise<void> => {
  assertPinnedCommit(pin.commit);
  const tree = await requireCommand(
    ['git', '-C', repository, 'rev-parse', '--verify', `${pin.commit}^{tree}`],
    { cwd: repository, env: hostToolEnvironment() },
    'reference.commit-unavailable',
  );
  if (tree.trim() !== pin.tree) {
    throw new VerificationRefusal('reference.tree-mismatch', `Commit ${pin.commit} does not hold tree ${pin.tree}.`);
  }
  await exportCommit(repository, pin.commit, destination);
  await assertSource(destination, pin);
};

const installReference = async (directory: string, pin: ReferencePin, bun: string): Promise<void> => {
  await requireCommand(
    [bun, 'install', '--frozen-lockfile', '--ignore-scripts'],
    {
      cwd: directory,
      env: hostToolEnvironment({ HOME: homedir(), PATH: `${path.dirname(bun)}:${process.env.PATH ?? ''}` }),
      timeoutMs: INSTALL_TIMEOUT_MS,
    },
    'reference.install-failed',
  );
  await assertSource(directory, pin);
};

const withMaterializationLock = async <Value>(directory: string, run: () => Promise<Value>): Promise<Value> => {
  const lockPath = `${directory}.lock`;
  let lock: Awaited<ReturnType<typeof open>>;
  try {
    lock = await open(lockPath, 'wx', 0o600);
  } catch (error) {
    if (errorCode(error) === 'EEXIST') {
      throw new VerificationRefusal(
        'reference.busy',
        `Another process materializes the reference (${path.basename(lockPath)}). If none runs, remove that file.`,
      );
    }
    throw error;
  }
  try {
    return await run();
  } finally {
    await lock.close();
    await rm(lockPath, { force: true });
  }
};

/** Reject a reference whose source, locks or installed dependencies differ from what was pinned and recorded. */
export const verifyReferenceTree = async (
  pin: ReferencePin,
  cacheRoot: string = verificationCacheRoot(),
): Promise<ReferenceTree> => {
  assertSupportedPlatform(pin);
  const bun = await resolvePinnedBun(pin.toolchain.bun);
  const directory = referenceDirectory(cacheRoot, pin.commit);
  if (!(await directoryExists(directory))) {
    throw new VerificationRefusal('reference.absent', 'The reference is not materialized. Run `reference` first.');
  }
  await assertSource(directory, pin);
  const receipt = await readRecordFile(
    DependencyReceipt,
    dependencyReceiptPath(directory),
    'reference.dependencies-unrecorded',
    'The dependency receipt',
  );
  const { sha256: dependencySha256 } = await digestDependencies(directory);
  if (receipt.commit !== pin.commit || receipt.bun !== pin.toolchain.bun || receipt.sha256 !== dependencySha256) {
    throw new VerificationRefusal(
      'reference.dependencies-mismatch',
      'The installed dependencies differ from those recorded when the reference was materialized.',
    );
  }
  return { bun, dependencySha256, directory, pin };
};

/** Build the pinned source and its locked dependencies in the cache, or verify the copy already there. */
export const materializeReference = async (
  pin: ReferencePin,
  { cacheRoot = verificationCacheRoot(), repository }: MaterializeOptions,
): Promise<ReferenceTree> => {
  assertPinnedCommit(pin.commit);
  assertSupportedPlatform(pin);
  const bun = await resolvePinnedBun(pin.toolchain.bun);
  const directory = referenceDirectory(cacheRoot, pin.commit);
  if (await directoryExists(directory)) {
    return verifyReferenceTree(pin, cacheRoot);
  }
  await mkdir(path.dirname(directory), { mode: 0o700, recursive: true });
  return withMaterializationLock(directory, async () => {
    const staging = await mkdtemp(`${directory}.partial-`);
    try {
      const source = path.join(staging, 'source');
      await exportReferenceSource(pin, repository, source);
      await installReference(source, pin, bun);
      const { entries, sha256: dependencySha256 } = await digestDependencies(source);
      const receipt: typeof DependencyReceipt.Type = {
        bun: pin.toolchain.bun,
        commit: pin.commit,
        entries,
        platform: `${process.platform}-${process.arch}`,
        sha256: dependencySha256,
        version: 1,
      };
      await writeFile(dependencyReceiptPath(directory), `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
      await rename(source, directory);
      return { bun, dependencySha256, directory, pin };
    } finally {
      await rm(staging, { force: true, recursive: true });
    }
  });
};
