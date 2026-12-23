import path from 'node:path';
import { VerificationRefusal } from './refusal';

export interface CommandResult {
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}

interface CommandOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DIAGNOSTIC_LIMIT = 2000;

/** A trusted host command (git, tar, the pinned Bun). Its environment is exactly `env`. */
export const runCommand = async (command: readonly string[], options: CommandOptions): Promise<CommandResult> => {
  const child = Bun.spawn([...command], {
    cwd: options.cwd,
    env: { ...options.env },
    killSignal: 'SIGKILL',
    stderr: 'pipe',
    stdin: 'ignore',
    stdout: 'pipe',
    timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stderr, stdout };
};

export const requireCommand = async (
  command: readonly string[],
  options: CommandOptions,
  code: string,
): Promise<string> => {
  const result = await runCommand(command, options);
  if (result.exitCode !== 0) {
    throw new VerificationRefusal(code, `${path.basename(command[0] ?? '')} exited ${result.exitCode}.`, {
      detail: result.stderr.trim().slice(-DIAGNOSTIC_LIMIT),
    });
  }
  return result.stdout;
};

/** What a trusted host command needs from the host, and nothing else. */
export const hostToolEnvironment = (extra: Readonly<Record<string, string>> = {}): Record<string, string> => ({
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  LC_ALL: 'C',
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  ...extra,
});
