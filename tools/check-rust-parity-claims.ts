import path from 'node:path';

/**
 * The scenarios of the verification harness that the Rust candidate claims to pass, from `crates/parity.json`:
 * `bun tools/check-rust-parity-claims.ts <reviewed revision> <revision>`.
 *
 * Prints the claims of the second revision on one line, and refuses them when one claimed by the first is missing. Both
 * are read as Git objects, so that this can run from a checkout of the reviewed revision, whose rule it then applies.
 */

const CLAIMS_FILE = 'crates/parity.json';
const SCENARIO_ID = /^[a-z0-9][a-z0-9.-]*$/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export const parseParityClaims = (text: string): readonly string[] => {
  const claims: unknown = JSON.parse(text);
  if (!(isRecord(claims) && claims.version === 1 && Array.isArray(claims.scenarios))) {
    throw new Error(`${CLAIMS_FILE} must be { "version": 1, "scenarios": [...] }.`);
  }
  const scenarios: unknown[] = claims.scenarios;
  if (!scenarios.every((id): id is string => typeof id === 'string' && SCENARIO_ID.test(id))) {
    throw new Error(`${CLAIMS_FILE} has an entry that is not a scenario id.`);
  }
  if (new Set(scenarios).size !== scenarios.length) {
    throw new Error(`${CLAIMS_FILE} names a scenario twice.`);
  }
  return scenarios;
};

export const withdrawnClaims = (base: readonly string[], current: readonly string[]): readonly string[] =>
  base.filter((id) => !current.includes(id));

const git = async (root: string, ...args: readonly string[]): Promise<string | undefined> => {
  const child = Bun.spawn(['git', ...args], { cwd: root, stderr: 'ignore', stdout: 'pipe' });
  const [exitCode, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  return exitCode === 0 ? output : undefined;
};

/** What `revision` claims: nothing when it predates the file. */
export const claimsAt = async (root: string, revision: string): Promise<readonly string[]> => {
  if ((await git(root, 'rev-parse', '--verify', '--quiet', `${revision}^{commit}`)) === undefined) {
    throw new Error(`${revision} is not a commit of this repository.`);
  }
  const listed = await git(root, 'ls-tree', '--name-only', revision, '--', CLAIMS_FILE);
  if (listed === undefined) {
    throw new Error(`The files of ${revision} cannot be read.`);
  }
  if (listed.trim() === '') {
    return [];
  }
  const text = await git(root, 'show', `${revision}:${CLAIMS_FILE}`);
  if (text === undefined) {
    throw new Error(`${CLAIMS_FILE} of ${revision} cannot be read.`);
  }
  return parseParityClaims(text);
};

if (import.meta.main) {
  const root = path.resolve(import.meta.dir, '..');
  const [reviewed, revision, ...rest] = process.argv.slice(2);
  if (reviewed === undefined || revision === undefined || rest.length > 0) {
    throw new Error('Usage: bun tools/check-rust-parity-claims.ts <reviewed revision> <revision>');
  }
  const current = await claimsAt(root, revision);
  const withdrawn = withdrawnClaims(await claimsAt(root, reviewed), current);
  for (const id of withdrawn) {
    console.error(`${id} is claimed by the reviewed revision and withdrawn by this one.`);
  }
  if (withdrawn.length > 0) {
    process.exitCode = 1;
  } else {
    console.log(current.join(' '));
  }
}
