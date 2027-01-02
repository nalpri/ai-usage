import path from 'node:path';
import {
  createProductionEnvironment,
  enginePortOptions,
  type ProductionSupervisorOptions,
  runProduction,
} from './start-production';

/** `bun run start:typescript`: the same supervisor with the TypeScript engine and web server, as long as they are here. */

export const createProductionSupervisorCommands = (
  rootDirectory: string,
  environment: Readonly<Record<string, string>>,
): ProductionSupervisorOptions['commands'] => {
  // Each child runs in its own process group, so a supervisor killed without its graceful stop reaches neither.
  const run = [process.execPath, '--no-orphans', '--no-env-file'];
  const engine = path.join(rootDirectory, 'apps', 'usage-engine', 'src', 'main.ts');
  return {
    engine: [...run, engine, 'serve', ...enginePortOptions(environment)],
    web: [...run, path.join(rootDirectory, 'apps', 'web', 'start.mjs')],
  };
};

if (import.meta.main) {
  try {
    const rootDirectory = path.resolve(import.meta.dirname, '..');
    const environment = createProductionEnvironment(rootDirectory);
    const commands = createProductionSupervisorCommands(rootDirectory, environment);
    process.exitCode = await runProduction(rootDirectory, environment, commands);
  } catch {
    process.stderr.write('Production supervisor failed.\n');
    process.exitCode = 1;
  }
}
