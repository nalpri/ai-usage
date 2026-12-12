import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const checker = path.join(import.meta.dir, 'check-public-package-exports.ts');
const repositoryRoot = path.resolve(import.meta.dir, '..');
const fixtures: string[] = [];
// Assembled at runtime: written out in an import statement, a fixture specifier would be scanned by the checker
// on this test file itself when it runs over the repository.
const librarySpecifier = (subpath?: string): string =>
  ['@ai-usage', 'library', ...(subpath ? [subpath] : [])].join('/');
const undeclaredSubpath = librarySpecifier('internal');

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => rm(fixture, { force: true, recursive: true })));
});

/** Runs the checker the way `bun run lint` does: as a script whose working directory is the repository root. */
const runChecker = (root: string) => {
  const result = Bun.spawnSync([process.execPath, checker], { cwd: root, stderr: 'pipe', stdout: 'pipe' });
  return { exitCode: result.exitCode, stderr: result.stderr.toString() };
};

const writeSource = async (root: string, relativeFile: string, text: string): Promise<void> => {
  const file = path.join(root, relativeFile);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
};

const importOf = (specifier: string): string => `import { value } from '${specifier}';\n`;

/** A workspace with a library exposing its root (plus `extraExports`), and a Web package that imports the root. */
const createFixture = async (extraExports: Record<string, unknown> = {}): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-public-exports-'));
  fixtures.push(root);
  await writeSource(
    root,
    'packages/library/package.json',
    `${JSON.stringify({ exports: { '.': './src/index.ts', ...extraExports }, name: '@ai-usage/library' })}\n`,
  );
  await writeSource(root, 'apps/web/src/main.ts', importOf(librarySpecifier()));
  return root;
};

const writeUndeclaredImport = (root: string, relativeFile: string): Promise<void> =>
  writeSource(root, relativeFile, `import '${undeclaredSubpath}';\n`);

const unimportedMessage = (key: string): string =>
  `Export ${key} of @ai-usage/library is imported by no file; remove it or import it.`;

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

test('reports a declared source export that no file imports', async () => {
  const root = await createFixture({ './unused': './src/unused.ts' });

  const result = runChecker(root);

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(unimportedMessage('./unused'));
  expect(result.stderr).not.toContain(unimportedMessage('.'));
});

test('accepts a source export imported only by a test file', async () => {
  const root = await createFixture({ './tested': './src/tested.ts' });
  await writeSource(root, 'packages/library/src/tested.test.ts', importOf(librarySpecifier('tested')));

  expect(runChecker(root)).toEqual({ exitCode: 0, stderr: '' });
});

test('reports a source export imported only by its own target file', async () => {
  const root = await createFixture({ './self': { import: './src/self.ts', types: './src/self.ts' } });
  await writeSource(root, 'packages/library/src/self.ts', importOf(librarySpecifier('self')));

  const result = runChecker(root);

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(unimportedMessage('./self'));
});

test('takes the import condition as the target when it names a different file than the types condition', async () => {
  const root = await createFixture({ './typed': { import: './src/typed.ts', types: './src/typed.d.ts' } });
  await writeSource(root, 'packages/library/src/typed.ts', importOf(librarySpecifier('typed')));

  const result = runChecker(root);

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(unimportedMessage('./typed'));
});

test('does not check a wildcard export, even one whose target lies in the source directory', async () => {
  const root = await createFixture({ './parts/*': './src/parts/*.ts' });

  expect(runChecker(root)).toEqual({ exitCode: 0, stderr: '' });
});

test('does not check an export whose target lies outside the source directory', async () => {
  const root = await createFixture({ './styles': './styled-system/x.js' });

  expect(runChecker(root)).toEqual({ exitCode: 0, stderr: '' });
});

test('counts a Bun.resolveSync of a source export as an importer', async () => {
  const root = await createFixture({ './located': './src/located.ts' });
  await writeSource(root, 'tools/locate.ts', `Bun.resolveSync('${librarySpecifier('located')}', import.meta.dir);\n`);

  expect(runChecker(root)).toEqual({ exitCode: 0, stderr: '' });
});

test('accepts a Bun.resolveSync of an undeclared subpath, which a test may use to assert it fails', async () => {
  const root = await createFixture();
  await writeSource(
    root,
    'packages/library/src/entry.test.ts',
    `Bun.resolveSync('${undeclaredSubpath}', import.meta.dir);\n`,
  );

  expect(runChecker(root)).toEqual({ exitCode: 0, stderr: '' });
});

test('ignores importers in a Stryker sandbox or a nested worktree when counting importers', async () => {
  const root = await createFixture({ './hidden': './src/hidden.ts' });
  await writeSource(root, 'apps/web/.stryker-tmp/sandbox-x/src/index.ts', importOf(librarySpecifier('hidden')));
  await writeSource(root, '.claude/worktrees/w/apps/web/src/index.ts', importOf(librarySpecifier('hidden')));

  const result = runChecker(root);

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(unimportedMessage('./hidden'));
});

test('the repository imports only declared exports and imports every declared source export', () => {
  expect(runChecker(repositoryRoot)).toEqual({ exitCode: 0, stderr: '' });
});
