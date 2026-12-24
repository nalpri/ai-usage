import { cp } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { withProductionBuildLock } from '../sveltekit-production-build.ts';

/**
 * Builds the application as static files: `bun run build:static [--out <absolute directory>]`. They are in
 * `.output-build/static`, and a copy is in the directory that is named, which must not be there yet.
 */

const webDirectory = path.resolve(import.meta.dirname, '..');
const repositoryDirectory = path.resolve(webDirectory, '../..');

const run = async (cwd: string, command: readonly string[], environment: Record<string, string> = {}) => {
  const child = Bun.spawn(['bun', '--no-env-file', ...command], {
    cwd,
    env: { ...process.env, ...environment },
    stderr: 'inherit',
    stdin: 'ignore',
    stdout: 'inherit',
  });
  const exitCode = await child.exited;
  if (exitCode !== 0) {
    throw new Error(`The static build failed with exit code ${exitCode}: ${command.join(' ')}`);
  }
};

const { out } = parseArgs({ options: { out: { type: 'string' } } }).values;
if (out !== undefined && !path.isAbsolute(out)) {
  throw new Error('--out takes an absolute directory.');
}
await withProductionBuildLock(webDirectory, async () => {
  await run(repositoryDirectory, ['--filter', '@ai-usage/design-system', 'build']);
  await run(repositoryDirectory, ['--filter', '@ai-usage/api-client', 'build']);
  await run(webDirectory, ['run', 'dev:prepare']);
  await run(webDirectory, ['--bun', 'vite', 'build', '--config', 'vite.static.config.ts'], { NODE_ENV: 'production' });
  if (out !== undefined) {
    await cp(path.join(webDirectory, '.output-build/static'), out, {
      errorOnExist: true,
      force: false,
      recursive: true,
    });
  }
});
