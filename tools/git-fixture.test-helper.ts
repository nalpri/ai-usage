const KEPT_VARIABLES = ['HOME', 'PATH', 'TMPDIR'] as const;

/**
 * What a process that works on a repository made by a test may know. A Git hook exports `GIT_DIR`, `GIT_INDEX_FILE` and
 * `GIT_WORK_TREE`, and a test started from one would otherwise write to the repository of the caller.
 */
export const fixtureEnvironment = (added: Readonly<Record<string, string>> = {}): Record<string, string> => ({
  ...Object.fromEntries(
    KEPT_VARIABLES.flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    }),
  ),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  ...added,
});

/** Runs Git in a repository made by a test, and answers what it prints. */
export const fixtureGit = async (repository: string, ...args: readonly string[]): Promise<string> => {
  const child = Bun.spawn(['git', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
    cwd: repository,
    env: fixtureEnvironment(),
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} exited ${exitCode}: ${stderr}`);
  }
  return stdout.trim();
};
