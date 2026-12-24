import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { incompatibilities } from './compatibility';
import { DESCRIPTION_PATH, readDescription } from './description';

/**
 * `bun run check:api [revision]`: refuses a description that a page made for the one of the revision could not go on
 * with, `origin/main` unless another is named. A new major version in the description is what allows it.
 */

const repository = path.resolve(import.meta.dir, '../..');

const git = async (...command: readonly string[]): Promise<{ readonly output: string; readonly status: number }> => {
  const child = Bun.spawn(['git', ...command], { cwd: repository, stderr: 'pipe', stdout: 'pipe' });
  const [status, output, error] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { output: status === 0 ? output : error, status };
};

const succeeded = async (...command: readonly string[]): Promise<string> => {
  const { output, status } = await git(...command);
  if (status !== 0) {
    throw new Error(`git ${command.join(' ')} exited ${status}: ${output}`);
  }
  return output;
};

const revision = process.argv[2] ?? 'origin/main';
const commit = (await succeeded('rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`)).trim();
const listed = await succeeded('ls-tree', '--name-only', commit, '--', DESCRIPTION_PATH);

if (listed === '') {
  console.log(`${revision} has no description of the API yet.`);
} else {
  const before = readDescription(JSON.parse(await succeeded('show', `${commit}:${DESCRIPTION_PATH}`)));
  const after = readDescription(JSON.parse(await readFile(path.join(repository, DESCRIPTION_PATH), 'utf8')));
  const problems = incompatibilities(before, after);
  const isRefused = after.major < before.major || (after.major === before.major && problems.length > 0);
  for (const problem of problems) {
    console.log(problem);
  }
  if (isRefused) {
    console.error(
      `A page made for the description of ${revision} could not go on with this one. Keep what it relies on, or raise the major version in crates/ai-usage-contract/src/openapi.rs.`,
    );
    process.exitCode = 1;
  } else {
    console.log(`The description is compatible with the one of ${revision}, or has a new major version.`);
  }
}
