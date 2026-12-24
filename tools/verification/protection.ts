import { VerificationRefusal } from './refusal';
import { hostToolEnvironment, requireCommand, runCommand } from './run-command';

const VERIFIER = 'tools/verification/';
/** Beside the verifier: what documents it, starts it and installs what it runs on. Everything else is the product. */
const COMPANION_DIRECTORIES = ['.github/', 'docs/', 'plans/', 'tools/'];
const COMPANION_FILE = /^(?:[^/]+\.(?:json|lock|md)|\.gitignore)$/;
/** Tools that are how the product is started. */
const PRODUCT_TOOLS: ReadonlySet<string> = new Set(['tools/run-web-demo.ts', 'tools/start-production.ts']);
/** What builds a candidate and what says which scenarios it claims: with the harness, they would decide its verdict. */
const CANDIDATE_TOOLS = /^tools\/(?:build-candidate|check-rust-[^/]+?)(?:\.test)?\.ts$/;

const COMMIT = /^[0-9a-f]{40}$/;

export type ChangeKind = 'product' | 'unrelated' | 'verifier';

/** What a change is about, or why it cannot be judged. */
export type ProtectionVerdict =
  | {
      readonly code: 'protection.mixed-change';
      readonly product: readonly string[];
      readonly verifier: readonly string[];
    }
  | { readonly kind: ChangeKind; readonly verifier: readonly string[] };

const isProduct = (file: string): boolean =>
  PRODUCT_TOOLS.has(file) ||
  CANDIDATE_TOOLS.test(file) ||
  !(COMPANION_DIRECTORIES.some((directory) => file.startsWith(directory)) || COMPANION_FILE.test(file));

/**
 * What an implementation is held to is changed apart from the implementation, so that each such change is seen and
 * decided for itself. A change of both could make its own fault pass.
 */
export const judgeChange = (files: readonly string[]): ProtectionVerdict => {
  const verifier = files.filter((file) => file.startsWith(VERIFIER));
  const product = files.filter(isProduct);
  if (verifier.length > 0 && product.length > 0) {
    return { code: 'protection.mixed-change', product, verifier };
  }
  if (verifier.length > 0) {
    return { kind: 'verifier', verifier };
  }
  return { kind: product.length > 0 ? 'product' : 'unrelated', verifier };
};

const git = (repository: string, code: string, ...args: readonly string[]): Promise<string> =>
  requireCommand(['git', '-C', repository, ...args], { cwd: repository, env: hostToolEnvironment() }, code);

export interface Protection {
  /** The reviewed revision whose expectations hold, which is the one this code runs from. */
  readonly protectedCommit: string;
  readonly verdict: ProtectionVerdict;
}

/**
 * Judges a candidate commit from a checkout of the revision it wants to change. The candidate is read as Git objects:
 * none of its files is run or written.
 */
export const protectFrom = async (repository: string, candidate: string): Promise<Protection> => {
  if (!COMMIT.test(candidate)) {
    throw new VerificationRefusal('protection.unnamed-candidate', 'A candidate is named by its full commit.');
  }
  const status = await git(repository, 'protection.no-repository', 'status', '--porcelain', '--', VERIFIER);
  if (status !== '') {
    throw new VerificationRefusal(
      'protection.verifier-altered',
      'The files of this verifier are not the reviewed ones.',
    );
  }
  const protectedCommit = (await git(repository, 'protection.no-repository', 'rev-parse', 'HEAD')).trim();
  const { exitCode } = await runCommand(
    ['git', '-C', repository, 'merge-base', '--is-ancestor', protectedCommit, candidate],
    { cwd: repository, env: hostToolEnvironment() },
  );
  if (exitCode !== 0) {
    throw new VerificationRefusal(
      'protection.not-a-descendant',
      'The candidate is unknown here, or it does not contain the revision that protects it.',
    );
  }
  const names = await git(
    repository,
    'protection.no-difference',
    ...['diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', protectedCommit, candidate],
  );
  return { protectedCommit, verdict: judgeChange(names.split('\0').filter((file) => file !== '')) };
};
