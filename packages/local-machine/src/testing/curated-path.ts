import { mkdir, symlink } from 'node:fs/promises';
import path from 'node:path';

/**
 * The only host executables an engine or CLI test process may find on its `PATH`. Harness and
 * provider CLIs (`claude`, `codex`, `opencode`, `cursor`, `gh`, `acli`) are absent, exactly as on a
 * CI runner, so a test never detects, runs or probes the operator's installed tools. A test that
 * needs one writes its own fake into its own bin directory and prepends it. `ps` is listed because
 * the review-attempt process observer spawns it; `mktemp` and `rm` because the production smoke runs
 * the `apps/web` `dev:prepare` script, which uses both.
 *
 * `apps/cli/src/test-support/run-cli.ts` keeps a copy of this list (the CLI may not import
 * local-machine); change both together.
 */
export const CURATED_HOST_COMMANDS = ['bun', 'git', 'sh', 'ps', 'mktemp', 'rm'] as const;

/** Git fixtures read neither the operator's global nor the system configuration. */
export const FIXTURE_GIT_ENVIRONMENT = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } as const;

export interface CreateCuratedPathOptions {
  /** The `PATH` the host commands are resolved on. Defaults to the test runner's own `PATH`. */
  readonly hostPath?: string;
}

/**
 * Creates `<root>/curated-bin` (owner-only) holding one symlink per curated host command and returns
 * that directory as the whole `PATH` value. Throws, naming the command, when the host lacks one.
 */
export const createCuratedPath = async (root: string, options: CreateCuratedPathOptions = {}): Promise<string> => {
  const hostPath = options.hostPath ?? process.env.PATH ?? '';
  const directory = path.join(root, 'curated-bin');
  const targets = CURATED_HOST_COMMANDS.map((command) => {
    const target = Bun.which(command, { PATH: hostPath });
    if (target === null) {
      throw new Error(`The curated test PATH needs \`${command}\` on the host PATH, and it is not there.`);
    }
    return { command, target };
  });
  await mkdir(directory, { mode: 0o700, recursive: true });
  await Promise.all(targets.map(async ({ command, target }) => await symlink(target, path.join(directory, command))));
  return directory;
};
