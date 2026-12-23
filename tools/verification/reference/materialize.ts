import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { digestTree, sha256 } from '../digest';
import { withLease } from '../lease';
import { errorCode, VerificationRefusal } from '../refusal';
import { hostToolEnvironment, requireCommand } from '../run-command';
import { resolvePinnedBun } from '../toolchain';
import { assertPinnedCommit, assertSupportedPlatform, type ReferencePin } from './pin';

export const CACHE_VARIABLE = 'AI_USAGE_VERIFICATION_CACHE';

const INSTALL_TIMEOUT_MS = 300_000;

export interface ReferenceTree {
  readonly bun: string;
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

/** Digested apart, against its own pin. Everything else below the reference is source, or does not belong there. */
const DEPENDENCIES = 'node_modules';

/** The production web build. Only a copy made for it holds one, under a pinned digest of its own. */
export const WEB_OUTPUT = 'apps/web/.output-build';

/** Everything else counts, a repository included: the reference is an export and holds none. */
export const digestReferenceSource = (directory: string, digestedApart: readonly string[] = []) =>
  digestTree(directory, (relativePath) => relativePath === DEPENDENCIES || digestedApart.includes(relativePath));

const digestDependencies = (directory: string) => digestTree(path.join(directory, DEPENDENCIES));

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

/** A link to a directory is not one: what it leads to is checked and may still belong to somebody else. */
export const isRealDirectory = async (directory: string): Promise<boolean> => {
  try {
    return (await lstat(directory)).isDirectory();
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return false;
    }
    throw error;
  }
};

export const directoryExists = async (directory: string): Promise<boolean> => {
  try {
    return (await stat(directory)).isDirectory();
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return false;
    }
    throw error;
  }
};

/** The pin names a commit, not another object, and that commit descends from everything it claims to contain. */
const assertCommit = async (pin: ReferencePin, repository: string): Promise<void> => {
  assertPinnedCommit(pin.commit);
  const git = (...args: string[]): Promise<string> =>
    requireCommand(
      ['git', '-C', repository, ...args],
      { cwd: repository, env: hostToolEnvironment() },
      'reference.commit-unavailable',
    );
  const kind = await git('cat-file', '-t', pin.commit);
  const tree = await git('rev-parse', '--verify', `${pin.commit}^{tree}`);
  if (kind.trim() !== 'commit') {
    throw new VerificationRefusal('reference.not-a-commit', `${pin.commit} names a ${kind.trim()}.`);
  }
  for (const contained of [pin.planning.main, ...pin.contains.map(({ commit }) => commit)]) {
    const base = await git('merge-base', contained, pin.commit);
    if (base.trim() !== contained) {
      throw new VerificationRefusal('reference.not-contained', `${pin.commit} does not contain ${contained}.`);
    }
  }
  if (tree.trim() !== pin.tree) {
    throw new VerificationRefusal('reference.tree-mismatch', `Commit ${pin.commit} does not hold tree ${pin.tree}.`);
  }
};

/** Export the pinned commit from Git objects. The caller's working tree, index and branch play no part. */
export const exportReferenceSource = async (
  pin: ReferencePin,
  repository: string,
  destination: string,
): Promise<void> => {
  await assertCommit(pin, repository);
  await exportCommit(repository, pin.commit, destination);
  await assertSource(destination, pin);
};

/** The operator's home, package cache and Bun configuration play no part: the install has its own, in the cache. */
const installReference = async (
  directory: string,
  pin: ReferencePin,
  bun: string,
  cacheRoot: string,
): Promise<void> => {
  const home = path.join(cacheRoot, 'home');
  await mkdir(home, { mode: 0o700, recursive: true });
  await requireCommand(
    [bun, 'install', '--frozen-lockfile', '--ignore-scripts'],
    {
      cwd: directory,
      env: hostToolEnvironment({
        BUN_INSTALL_CACHE_DIR: path.join(cacheRoot, 'packages'),
        HOME: home,
        PATH: `${path.dirname(bun)}:${process.env.PATH ?? ''}`,
      }),
      timeoutMs: INSTALL_TIMEOUT_MS,
    },
    'reference.install-failed',
  );
  await assertSource(directory, pin);
};

export const assertDependencies = async (directory: string, pin: ReferencePin): Promise<void> => {
  // A link would pass the digest of its target while workspace packages resolve beside that target.
  if (!(await lstat(path.join(directory, DEPENDENCIES))).isDirectory()) {
    throw new VerificationRefusal('reference.dependencies-mismatch', 'The installed dependencies are not a directory.');
  }
  const { sha256: actual } = await digestDependencies(directory);
  if (actual !== pin.dependencySha256) {
    throw new VerificationRefusal(
      'reference.dependencies-mismatch',
      `The installed dependencies digest to ${actual}, not the pinned ${pin.dependencySha256}.`,
    );
  }
};

/** Reject a reference whose source, locks or installed dependencies differ from the pin. */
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
  await assertDependencies(directory, pin);
  return { bun, directory, pin };
};

export const removeInterruptedBuilds = async (directory: string): Promise<void> => {
  const parent = path.dirname(directory);
  for (const name of await readdir(parent)) {
    if (name.startsWith(`${path.basename(directory)}.partial-`)) {
      await rm(path.join(parent, name), { force: true, recursive: true });
    }
  }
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
  await assertCommit(pin, repository);
  // A finished copy appears by rename and never changes, so any number of runs may verify it at once.
  if (await directoryExists(directory)) {
    return verifyReferenceTree(pin, cacheRoot);
  }
  await mkdir(path.dirname(directory), { mode: 0o700, recursive: true });
  return withLease(directory, 'reference.busy', async () => {
    if (await directoryExists(directory)) {
      return verifyReferenceTree(pin, cacheRoot);
    }
    await removeInterruptedBuilds(directory);
    const staging = await mkdtemp(`${directory}.partial-`);
    try {
      const source = path.join(staging, 'source');
      await exportReferenceSource(pin, repository, source);
      await installReference(source, pin, bun, cacheRoot);
      await assertDependencies(source, pin);
      await rename(source, directory);
      return { bun, directory, pin };
    } finally {
      await rm(staging, { force: true, recursive: true });
    }
  });
};
