import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const checker = path.join(import.meta.dir, 'check-workspace-relative-paths.ts');
const fixtures: string[] = [];
// Assembled at runtime: written out, this test file would itself fail the checker it tests.
const relativeWorkspacePrefix = ['..', '..', 'packages', ''].join('/');

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => rm(fixture, { force: true, recursive: true })));
});

/** Runs the checker the way `bun run lint` does: as a script whose working directory is the repository root. */
const runChecker = (root: string) => {
  const result = Bun.spawnSync([process.execPath, checker], { cwd: root, stderr: 'pipe', stdout: 'pipe' });
  return { exitCode: result.exitCode, stderr: result.stderr.toString() };
};

const writeSource = async (root: string, relativeFile: string): Promise<void> => {
  const file = path.join(root, relativeFile);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `import '${relativeWorkspacePrefix}report-core/src/index';\n`);
};

const createFixture = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-relative-paths-'));
  fixtures.push(root);
  return root;
};

test('reports a relative path into another workspace package', async () => {
  const root = await createFixture();
  await writeSource(root, 'apps/web/src/index.ts');

  const result = runChecker(root);

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(`apps/web/src/index.ts:1:9 ${relativeWorkspacePrefix}`);
});

test('ignores the source copies in a Stryker mutation sandbox', async () => {
  const root = await createFixture();
  await writeSource(root, 'apps/web/.stryker-tmp/sandbox-x/src/index.ts');

  expect(runChecker(root)).toEqual({ exitCode: 0, stderr: '' });
});

test('ignores the files of a worktree nested under .claude', async () => {
  const root = await createFixture();
  await writeSource(root, '.claude/worktrees/w/apps/web/src/index.ts');

  expect(runChecker(root)).toEqual({ exitCode: 0, stderr: '' });
});
