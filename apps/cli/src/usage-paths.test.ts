import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cliInstallationRoot, resolveCliUsagePaths } from './usage-paths';

const cliEntrypoint = path.join(import.meta.dir, 'main.ts');

const PROCESS_KEYS = ['AI_USAGE_DATABASE_PATH', 'AI_USAGE_ENGINE_STATE_DIR', 'AI_USAGE_HOME', 'AI_USAGE_ROOT_DIR'];
const saved = new Map(PROCESS_KEYS.map((key) => [key, process.env[key]]));
const roots: string[] = [];

afterEach(async () => {
  for (const [key, value] of saved) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const baseEnv = { HOME: '/home/you' };

describe('CLI usage paths', () => {
  test('the config root is the installation, never the directory the CLI is started in', () => {
    const paths = resolveCliUsagePaths({
      cwd: '/elsewhere/repo',
      env: baseEnv,
      installationRoot: '/install/ai-usage',
    });
    expect(paths.configCwd).toBe('/install/ai-usage');
    expect(paths.operatorCwd).toBe('/elsewhere/repo');
  });

  test('an explicit AI_USAGE_ROOT_DIR still wins', () => {
    const paths = resolveCliUsagePaths({
      cwd: '/elsewhere/repo',
      env: { ...baseEnv, AI_USAGE_ROOT_DIR: '/engine/root' },
      installationRoot: '/install/ai-usage',
    });
    expect(paths.configCwd).toBe('/engine/root');
    expect(paths.operatorCwd).toBe('/elsewhere/repo');
  });

  test('a relative AI_USAGE_ROOT_DIR still fails', () => {
    expect(() =>
      resolveCliUsagePaths({
        cwd: '/elsewhere/repo',
        env: { ...baseEnv, AI_USAGE_ROOT_DIR: 'relative/root' },
        installationRoot: '/install/ai-usage',
      }),
    ).toThrow('Usage config root must be an absolute path.');
  });

  test('the installation root is the repository that holds this CLI', () => {
    const root = cliInstallationRoot();
    expect(path.isAbsolute(root)).toBe(true);
    expect(existsSync(path.join(root, 'apps', 'cli', 'package.json'))).toBe(true);
  });

  test('without an env option the process environment still selects the store, home and state', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cli-usage-paths-'));
    roots.push(root);
    process.env.AI_USAGE_DATABASE_PATH = path.join(root, 'store', 'usage.sqlite');
    process.env.AI_USAGE_HOME = path.join(root, 'home');
    process.env.AI_USAGE_ENGINE_STATE_DIR = path.join(root, 'state');
    delete process.env.AI_USAGE_ROOT_DIR;

    const paths = resolveCliUsagePaths({ installationRoot: '/install/ai-usage' });

    expect(paths.databasePath).toBe(path.join(root, 'store', 'usage.sqlite'));
    expect(paths.homeDirectory).toBe(path.join(root, 'home'));
    expect(paths.stateDirectory).toBe(path.join(root, 'state'));
    expect(paths.configCwd).toBe('/install/ai-usage');
  });

  test('the installed CLI ignores a .env and a bunfig.toml in the directory it is started in', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cli-usage-paths-'));
    roots.push(root);
    const project = path.join(root, 'project');
    const preloadMarker = path.join(root, 'preload-ran');
    await Bun.write(path.join(project, '.env'), 'AI_USAGE_ROOT_DIR=relative/root\n');
    await writeFile(path.join(project, 'bunfig.toml'), 'preload = ["./preload.ts"]\n');
    await writeFile(path.join(project, 'preload.ts'), `await Bun.write(${JSON.stringify(preloadMarker)}, 'ran');\n`);
    // Executes the entrypoint itself, so its shebang decides what Bun reads at startup.
    const run = (extraEnv: Record<string, string>) =>
      Bun.spawnSync([cliEntrypoint, '--help'], {
        cwd: project,
        env: {
          AI_USAGE_DATABASE_PATH: path.join(root, 'state', 'usage.sqlite'),
          AI_USAGE_ENGINE_STATE_DIR: path.join(root, 'state'),
          AI_USAGE_HOME: path.join(root, 'home'),
          HOME: path.join(root, 'home'),
          PATH: `${path.dirname(process.execPath)}:${process.env.PATH ?? ''}`,
          ...extraEnv,
        },
        stderr: 'pipe',
        stdout: 'pipe',
      });

    const startedInProject = run({});
    expect(startedInProject.stderr.toString()).not.toContain('Usage config root must be an absolute path.');
    expect(startedInProject.exitCode).toBe(0);
    expect(existsSync(preloadMarker)).toBe(false);

    // A root the parent process passes explicitly still reaches the CLI.
    const explicitRoot = run({ AI_USAGE_ROOT_DIR: 'relative/root' });
    expect(explicitRoot.stderr.toString()).toContain('Usage config root must be an absolute path.');
    expect(explicitRoot.exitCode).not.toBe(0);
  }, 20_000);
});
