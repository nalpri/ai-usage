import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const checker = path.join(import.meta.dir, 'check-public-package-exports.ts');
const fixtures: string[] = [];
// Assembled at runtime: written out in an import statement, it would fail the checker on this test file itself.
const undeclaredSubpath = ['@ai-usage', 'library', 'internal'].join('/');

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => rm(fixture, { force: true, recursive: true })));
});

/** Runs the checker the way `bun run lint` does: as a script whose working directory is the repository root. */
const runChecker = (root: string) => {
  const result = Bun.spawnSync([process.execPath, checker], { cwd: root, stderr: 'pipe', stdout: 'pipe' });
  return { exitCode: result.exitCode, stderr: result.stderr.toString() };
};

/** A workspace with a library exposing only its root, and a Web package with no source yet. */
const createFixture = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-public-exports-'));
  fixtures.push(root);
  await mkdir(path.join(root, 'apps/web'), { recursive: true });
  await mkdir(path.join(root, 'packages/library'), { recursive: true });
  await writeFile(
    path.join(root, 'packages/library/package.json'),
    `${JSON.stringify({ exports: { '.': './src/index.ts' }, name: '@ai-usage/library' })}\n`,
  );
  return root;
};

const writeUndeclaredImport = async (root: string, relativeFile: string): Promise<void> => {
  const file = path.join(root, relativeFile);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `import '${undeclaredSubpath}';\n`);
};

test('reports an import of a subpath the package does not export', async () => {
  const root = await createFixture();
  await writeUndeclaredImport(root, 'apps/web/src/index.ts');

  const result = runChecker(root);

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(`apps/web/src/index.ts:1 ${undeclaredSubpath}`);
});

test('ignores the source copies in a Stryker mutation sandbox', async () => {
  const root = await createFixture();
  await writeUndeclaredImport(root, 'apps/web/.stryker-tmp/sandbox-x/src/index.ts');

  expect(runChecker(root)).toEqual({ exitCode: 0, stderr: '' });
});

test('ignores the files of a worktree nested under .claude', async () => {
  const root = await createFixture();
  await writeUndeclaredImport(root, '.claude/worktrees/w/apps/web/src/index.ts');

  expect(runChecker(root)).toEqual({ exitCode: 0, stderr: '' });
});
