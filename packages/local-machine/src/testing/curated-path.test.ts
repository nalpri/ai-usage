import { afterEach, describe, expect, test } from 'bun:test';
import { lstat, mkdtemp, readlink, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CURATED_HOST_COMMANDS, createCuratedPath, FIXTURE_GIT_ENVIRONMENT } from './curated-path';

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { force: true, recursive: true });
  }
});

const temporaryRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-curated-path-'));
  roots.push(root);
  return root;
};

const HARNESS_AND_PROVIDER_COMMANDS = ['claude', 'codex', 'opencode', 'cursor', 'gh', 'acli'] as const;
const MISSING_BUN_MESSAGE = /curated test PATH needs `bun` on the host PATH/;

describe('createCuratedPath', () => {
  test('resolves exactly the curated host commands and none of the harness or provider CLIs', async () => {
    const root = await temporaryRoot();
    const curatedPath = await createCuratedPath(root);

    expect(curatedPath).toBe(path.join(root, 'curated-bin'));
    for (const command of CURATED_HOST_COMMANDS) {
      expect(Bun.which(command, { PATH: curatedPath })).toBe(path.join(curatedPath, command));
    }
    for (const command of HARNESS_AND_PROVIDER_COMMANDS) {
      expect(Bun.which(command, { PATH: curatedPath })).toBeNull();
    }
  });

  test('links each command to the host executable and keeps the directory owner-only', async () => {
    const root = await temporaryRoot();
    const curatedPath = await createCuratedPath(root);

    expect((await stat(curatedPath)).mode % 0o1000).toBe(0o700);
    for (const command of CURATED_HOST_COMMANDS) {
      const link = path.join(curatedPath, command);
      expect((await lstat(link)).isSymbolicLink()).toBe(true);
      expect(await readlink(link)).toBe(Bun.which(command) ?? 'missing on the host PATH');
    }
  });

  test('a git run under the curated path reads no global or system configuration', async () => {
    const root = await temporaryRoot();
    const curatedPath = await createCuratedPath(root);
    // The host HOME stays in place on purpose: without the fixture variables git would read the
    // operator's global file from it, so an empty listing proves the variables take effect.
    const child = Bun.spawnSync(['git', 'config', '--show-origin', '--list'], {
      cwd: root,
      env: { HOME: process.env.HOME ?? root, PATH: curatedPath, ...FIXTURE_GIT_ENVIRONMENT },
      stderr: 'pipe',
      stdout: 'pipe',
    });

    expect(child.stdout.toString()).not.toContain('file:');
  });

  test('names the missing host command instead of returning an incomplete PATH', async () => {
    const root = await temporaryRoot();
    const emptyHostPath = path.join(root, 'empty-host-bin');

    await expect(createCuratedPath(root, { hostPath: emptyHostPath })).rejects.toThrow(MISSING_BUN_MESSAGE);
  });
});
