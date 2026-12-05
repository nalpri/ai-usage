import { describe, expect, test } from 'bun:test';
import { withCliSandbox } from './run-cli';

describe('withCliSandbox', () => {
  test('gives the CLI a PATH without the operator harness or provider CLIs', async () => {
    await withCliSandbox(({ environment }) => {
      const curatedPath = environment.PATH ?? '';
      expect(curatedPath).not.toBe('');
      for (const command of ['claude', 'codex', 'opencode', 'cursor', 'gh', 'acli']) {
        expect(Bun.which(command, { PATH: curatedPath })).toBeNull();
      }
      expect(Bun.which('bun', { PATH: curatedPath })).not.toBeNull();
      expect(Bun.which('git', { PATH: curatedPath })).not.toBeNull();
      expect(environment.GIT_CONFIG_GLOBAL).toBe('/dev/null');
      expect(environment.GIT_CONFIG_NOSYSTEM).toBe('1');
      return Promise.resolve();
    });
  });

  test('the CLI still runs under the curated PATH', async () => {
    await withCliSandbox(async ({ runCli }) => {
      const result = await runCli(['--help']);
      expect(result.stderr).toBe('');
      expect(result.exitCode).toBe(0);
    });
  });
});
