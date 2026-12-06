import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cliInstallationRoot, resolveCliUsagePaths } from './usage-paths';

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
});
