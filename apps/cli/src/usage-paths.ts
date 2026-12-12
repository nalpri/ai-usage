import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveUsageRuntimePaths } from '@ai-usage/usage-engine-control/node';
import { usageStorePath } from '@ai-usage/usage-store/reader';

export interface CliUsagePaths {
  readonly configCwd: string;
  readonly databasePath: string;
  readonly homeDirectory: string;
  readonly operatorCwd: string;
  readonly stateDirectory: string;
  readonly temporaryRoot: string;
}

export interface ResolveCliUsagePathsOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  /** Test seam; production uses `cliInstallationRoot()`. */
  readonly installationRoot?: string;
  readonly systemTemporaryRoot?: string;
}

/** The AI Usage checkout this CLI file belongs to: `apps/cli/src/usage-paths.ts` is three levels below it. */
export const cliInstallationRoot = (): string =>
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/**
 * The config root (where `ai-usage.config.ts` is read and the engine target identity is formed) is
 * `AI_USAGE_ROOT_DIR` when set, else the AI Usage installation (ADR 0103), as for the MCP server. The
 * CLI may be started in any project directory, so the caller's cwd is never used as that root and a
 * repository config there is never executed; file arguments still resolve against the caller's cwd.
 */
export const resolveCliUsagePaths = (options: ResolveCliUsagePathsOptions = {}): CliUsagePaths => {
  // Resolved here, not left to the shared default: the store, home and state variables must survive.
  const env = options.env ?? process.env;
  const installationRoot = options.installationRoot ?? cliInstallationRoot();
  const paths = resolveUsageRuntimePaths({
    cwd: options.cwd,
    databasePathForHome: usageStorePath,
    env: { ...env, AI_USAGE_ROOT_DIR: env.AI_USAGE_ROOT_DIR ?? installationRoot },
    systemTemporaryRoot: options.systemTemporaryRoot,
  });
  return {
    configCwd: paths.configCwd,
    databasePath: paths.databasePath,
    homeDirectory: paths.homeDirectory,
    operatorCwd: paths.operatorCwd,
    stateDirectory: paths.stateDirectory,
    temporaryRoot: paths.temporaryRoot,
  };
};
