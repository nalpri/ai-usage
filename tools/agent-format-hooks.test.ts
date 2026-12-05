import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Each agent's post-edit hook must fix the file the agent edited and nothing
 * else: a whole-repository fix rewrites files other sessions are writing.
 * The commands are read from the tracked hook configurations and run with the
 * payload each agent sends on stdin.
 */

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

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** Follows `keys` through objects and arrays of the parsed configuration and returns the string at the end. */
const readHookCommand = async (configPath: string, keys: readonly (number | string)[]): Promise<string> => {
  let value: unknown = JSON.parse(await readFile(path.join(repositoryRoot, configPath), 'utf8'));
  for (const key of keys) {
    value = isRecord(value) ? value[key] : undefined;
  }
  if (typeof value !== 'string') {
    throw new Error(`${configPath} has no hook command at ${keys.join('.')}.`);
  }
  return value;
};

interface HookCase {
  readonly commandKeys: readonly (number | string)[];
  readonly configPath: string;
  readonly name: string;
  readonly payload: (editedFile: string) => unknown;
}

const hookCases: readonly HookCase[] = [
  {
    commandKeys: ['hooks', 'afterFileEdit', 0, 'command'],
    configPath: '.cursor/hooks.json',
    name: 'Cursor afterFileEdit',
    payload: (editedFile) => ({ file_path: editedFile, hook_event_name: 'afterFileEdit' }),
  },
  {
    commandKeys: ['hooks', 'PostToolUse', 0, 'hooks', 0, 'command'],
    configPath: '.claude/settings.json',
    name: 'Claude Code PostToolUse Edit',
    payload: (editedFile) => ({
      hook_event_name: 'PostToolUse',
      tool_input: { file_path: editedFile },
      tool_name: 'Edit',
    }),
  },
  {
    commandKeys: ['hooks', 'PostToolUse', 0, 'hooks', 0, 'command'],
    configPath: '.codex/hooks.json',
    name: 'Codex PostToolUse apply_patch',
    // Ultracite reads the edited paths from the `*** Update File:` lines of any string in `tool_input`.
    payload: (editedFile) => ({
      hook_event_name: 'PostToolUse',
      tool_input: {
        command: `*** Begin Patch\n*** Update File: ${editedFile}\n@@\n-export const value = 0;\n+export const value={a:1};\n*** End Patch\n`,
      },
      tool_name: 'apply_patch',
    }),
  },
];

const createFixture = async (): Promise<{ binaryDirectory: string; fixture: string }> => {
  const fixture = await createTemporaryDirectory('ai-usage-agent-hooks-');
  const binaryDirectory = await createTemporaryDirectory('ai-usage-agent-hooks-bin-');
  await symlink(process.execPath, path.join(binaryDirectory, 'node'));
  await symlink(path.join(repositoryRoot, 'node_modules'), path.join(fixture, 'node_modules'), 'dir');
  await writeFile(path.join(fixture, '.gitignore'), 'node_modules/\n');
  await writeFile(path.join(fixture, 'biome.json'), await readFile(path.join(repositoryRoot, 'biome.json')));
  await writeFile(
    path.join(fixture, 'package.json'),
    `${JSON.stringify({ name: 'agent-hook-fixture', private: true, scripts: { fix: 'ultracite fix' } })}\n`,
  );
  await writeFile(path.join(fixture, 'edited.ts'), unformattedSource);
  await writeFile(path.join(fixture, 'untouched.ts'), unformattedSource);
  return { binaryDirectory, fixture };
};

describe('agent post-edit format hooks', () => {
  test.each(hookCases.map((hookCase) => [hookCase.name, hookCase] as const))(
    '%s fixes only the edited file',
    async (_name, hookCase) => {
      const command = await readHookCommand(hookCase.configPath, hookCase.commandKeys);
      const { binaryDirectory, fixture } = await createFixture();
      const untouchedBytes = await readFile(path.join(fixture, 'untouched.ts'));
      const inheritedPath = process.env.PATH;

      const child = Bun.spawn(['sh', '-c', command], {
        cwd: fixture,
        env: {
          ...process.env,
          PATH: inheritedPath ? `${binaryDirectory}${path.delimiter}${inheritedPath}` : binaryDirectory,
        },
        stderr: 'pipe',
        stdin: 'pipe',
        stdout: 'pipe',
      });
      child.stdin.write(JSON.stringify(hookCase.payload(path.join(fixture, 'edited.ts'))));
      child.stdin.end();
      const [exitCode, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);

      expect({ exitCode, stderr }).toMatchObject({ exitCode: 0 });
      expect(await readFile(path.join(fixture, 'edited.ts'), 'utf8')).toBe('export const value = { a: 1 };\n');
      expect(await readFile(path.join(fixture, 'untouched.ts'))).toEqual(untouchedBytes);
    },
    60_000,
  );
});
