import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const temporaryDirectories = new Set<string>();
const repositoryRoot = path.resolve(import.meta.dir, '..');
const unformattedSource = 'export const value={a:1};\n';

afterEach(async () => {
  await Promise.all([...temporaryDirectories].map((directory) => rm(directory, { force: true, recursive: true })));
  temporaryDirectories.clear();
});

const createTemporaryDirectory = async (prefix: string): Promise<string> => {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  temporaryDirectories.add(directory);
  return directory;
};

const writeFixtureFile = async (filePath: string, content: string | Uint8Array): Promise<void> => {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content);
};

/** A checkout root holding the repository Biome configuration, one unformatted file and two nested worktrees. */
const createCheckout = async (checkout: string): Promise<void> => {
  await mkdir(checkout, { recursive: true });
  // The Ultracite preset enables Biome's VCS integration, which requires an ignore file at the root.
  await writeFile(path.join(checkout, '.gitignore'), 'node_modules/\n');
  await writeFile(path.join(checkout, 'biome.json'), await readFile(path.join(repositoryRoot, 'biome.json')));
  await symlink(path.join(repositoryRoot, 'node_modules'), path.join(checkout, 'node_modules'), 'dir');
  await writeFile(path.join(checkout, 'unformatted.ts'), unformattedSource);
  await writeFixtureFile(path.join(checkout, '.claude/worktrees/inner/nested.ts'), unformattedSource);
  await writeFixtureFile(path.join(checkout, '.worktrees/other/nested2.ts'), unformattedSource);
};

const runUltraciteCheck = async (cwd: string): Promise<{ exitCode: number; output: string }> => {
  const runtimeBinaryDirectory = await createTemporaryDirectory('ai-usage-biome-nested-bin-');
  await symlink(process.execPath, path.join(runtimeBinaryDirectory, 'node'));
  const inheritedPath = process.env.PATH;
  const child = Bun.spawn([path.join(repositoryRoot, 'node_modules/.bin/ultracite'), 'check'], {
    cwd,
    env: {
      ...process.env,
      NO_COLOR: '1',
      PATH: inheritedPath ? `${runtimeBinaryDirectory}${path.delimiter}${inheritedPath}` : runtimeBinaryDirectory,
    },
    stderr: 'pipe',
    stdin: 'ignore',
    stdout: 'pipe',
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, output: `${stdout}\n${stderr}` };
};

describe('Biome file selection in a nested worktree', () => {
  test.each([
    ['a checkout under .claude/worktrees', 'host/.claude/worktrees/w'],
    ['a checkout without a .claude ancestor', 'plain'],
  ])(
    '%s checks its own files and skips its own nested worktrees',
    async (_label, relativeCheckout) => {
      const fixture = await createTemporaryDirectory('ai-usage-biome-nested-');
      const checkout = path.join(fixture, relativeCheckout);
      await createCheckout(checkout);

      const result = await runUltraciteCheck(checkout);

      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain('unformatted.ts');
      expect(result.output).not.toContain('nested.ts');
      expect(result.output).not.toContain('nested2.ts');
    },
    60_000,
  );
});
