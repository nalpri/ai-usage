import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const checker = path.join(import.meta.dir, 'check-public-package-exports.ts');
const fixtures: string[] = [];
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

test('leaves the Rust workspace alone at the root, and nothing of the same name elsewhere', async () => {
  const root = await createFixture();
  await writeUndeclaredImport(root, 'target/debug/build/out.ts');
  expect(runChecker(root)).toEqual({ exitCode: 0, stderr: '' });

  await writeUndeclaredImport(root, 'apps/web/src/target/index.ts');
  await writeUndeclaredImport(root, 'apps/web/src/crates/index.ts');
  const { stderr } = runChecker(root);
  expect(stderr).toContain('apps/web/src/target/index.ts:1');
  expect(stderr).toContain('apps/web/src/crates/index.ts:1');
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

test('fixture strings, comments and markup do not import or resolve packages', async () => {
  const root = await createFixture({ './unused': './src/unused.ts' });
  await writeSource(
    root,
    'tools/fixtures.test.ts',
    `
    const source = "import { x } from '@ai-usage/library/unused';";
    const resolution = "Bun.resolveSync('@ai-usage/library/unused', import.meta.dir)";
    // import('@ai-usage/library/internal')
    /* export * from '@ai-usage/library/unused'; */
  `,
  );
  await writeSource(
    root,
    'apps/web/src/Page.svelte',
    `
    <!-- <script>import '@ai-usage/library/unused';</script> -->
    <p>import '@ai-usage/library/internal';</p>
  `,
  );

  const result = runChecker(root);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(unimportedMessage('./unused'));
  expect(result.stderr).not.toContain(undeclaredSubpath);
});

test('counts module and instance scripts, type references, re-exports, dynamic imports and import.meta.resolve', async () => {
  const root = await createFixture({
    './module': './src/module.ts',
    './view': './src/view.ts',
    './reexport': './src/reexport.ts',
    './dynamic': './src/dynamic.ts',
    './resolved': './src/resolved.ts',
    './types': './src/types.ts',
  });
  await writeSource(
    root,
    'apps/web/src/Page.svelte',
    `
    <script module lang="ts">import type { Data } from '@ai-usage/library/module';</script>
    <script lang="ts">import '@ai-usage/library/view';</script>
  `,
  );
  await writeSource(
    root,
    'tools/main.ts',
    `
    export { x } from '@ai-usage/library/reexport';
    type Data = import('@ai-usage/library/types').Data;
    const lazy = () => import('@ai-usage/library/dynamic');
    const located = import.meta.resolve('@ai-usage/library/resolved');
  `,
  );

  expect(runChecker(root)).toEqual({ exitCode: 0, stderr: '' });
});

test('reports the original line of an undeclared import in a Svelte script', async () => {
  const root = await createFixture();
  await writeSource(
    root,
    'apps/web/src/Page.svelte',
    `
    <script lang="ts">
      import '@ai-usage/library/internal';
    </script>
  `,
  );
  expect(runChecker(root).stderr).toContain('apps/web/src/Page.svelte:3 @ai-usage/library/internal');
});

test('checks dynamic imports and resolutions in Svelte markup at their source lines', async () => {
  const root = await createFixture({ './lazy': './src/lazy.ts' });
  await writeSource(
    root,
    'apps/web/src/View.svelte',
    `<script lang="ts">let count = 1;</script>
<!-- import('${undeclaredSubpath}') -->
<button onclick={() => import('${undeclaredSubpath}')}>Load {count}</button>
{#if count}{import.meta.resolve('${librarySpecifier('lazy')}')}{/if}
`,
  );
  const result = runChecker(root);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(`View.svelte:3 ${undeclaredSubpath}`);
  expect(result.stderr).not.toContain('View.svelte:2');
  expect(result.stderr).not.toContain(unimportedMessage('./lazy'));
});
