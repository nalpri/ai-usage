/**
 * Runs one command with variables that only whoever starts it sets: `bun with-environment.ts <variables as JSON>
 * <command…>`. It has the streams of this program and ends as it does.
 */
const [variables = '{}', ...command] = process.argv.slice(2);

const child = Bun.spawn(command, {
  env: { ...process.env, ...(JSON.parse(variables) as Record<string, string>) },
  stderr: 'inherit',
  stdin: 'inherit',
  stdout: 'inherit',
});
await child.exited;
if (child.signalCode !== null) {
  process.kill(process.pid, child.signalCode);
}
process.exitCode = child.exitCode ?? 1;

export {};
