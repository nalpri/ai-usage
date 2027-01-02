import { rmSync } from 'node:fs';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildDemo } from './build-candidate';

/**
 * `bun run demo`: builds the web server and the pages of the demo, and serves them in a home of their own, which goes with
 * it. The server takes the address below by itself.
 *
 * `--prepare-only` and `--serve-only` are the demo of the TypeScript server with Vite, as long as its browser tests are
 * here.
 */

export const DEMO_HOST = '127.0.0.1';
export const DEMO_PORT = 4176;

const rootDirectory = path.resolve(import.meta.dirname, '..');
const webDirectory = path.join(rootDirectory, 'apps', 'web');

export interface DemoEnvironment extends Record<string, string> {
  TMPDIR: string;
  XDG_CACHE_HOME: string;
  XDG_CONFIG_HOME: string;
  XDG_DATA_HOME: string;
}

export const createDemoEnvironment = (
  temporaryHome: string,
  executablePath: string = process.env.PATH ?? '',
): DemoEnvironment => ({
  AI_USAGE_ROOT_DIR: temporaryHome,
  AI_USAGE_SVELTEKIT_PHASE: 'dev',
  BROWSER: 'none',
  HOME: temporaryHome,
  NO_COLOR: '1',
  PATH: executablePath,
  TMPDIR: path.join(temporaryHome, 'tmp'),
  TZ: 'Europe/Paris',
  VITE_AI_USAGE_DEMO: '1',
  VITE_AI_USAGE_E2E: '0',
  XDG_CACHE_HOME: path.join(temporaryHome, '.cache'),
  XDG_CONFIG_HOME: path.join(temporaryHome, '.config'),
  XDG_DATA_HOME: path.join(temporaryHome, '.local', 'share'),
});

export type DemoRunMode = 'build-and-serve' | 'prepare-only' | 'serve-only';

export const parseDemoRunMode = (arguments_: readonly string[]): DemoRunMode => {
  if (arguments_.length === 0) {
    return 'build-and-serve';
  }
  if (arguments_.length === 1 && arguments_[0] === '--prepare-only') {
    return 'prepare-only';
  }
  if (arguments_.length === 1 && arguments_[0] === '--serve-only') {
    return 'serve-only';
  }
  throw new Error('Usage: run-web-demo.ts [--prepare-only|--serve-only]');
};

export const runWebDemo = async (mode: DemoRunMode, root = rootDirectory): Promise<number> => {
  // With the environment of whoever asks for it, which is where the compiler is found.
  const built = mode === 'build-and-serve' ? await buildDemo(root) : undefined;
  const temporaryHome = await mkdtemp(path.join(tmpdir(), 'ai-usage-demo-'));
  let homeRemoved = false;
  const cleanupHome = (): void => {
    if (homeRemoved) {
      return;
    }
    homeRemoved = true;
    rmSync(temporaryHome, { force: true, recursive: true });
  };
  const environment = createDemoEnvironment(temporaryHome);
  let activeChild: Bun.Subprocess | undefined;
  let forceKillTimer: Timer | undefined;
  let stopping = false;
  const terminateChild = (child: Bun.Subprocess): void => {
    if (child.exitCode !== null) {
      return;
    }
    child.kill('SIGTERM');
    forceKillTimer = setTimeout(() => {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
      }
    }, 3000);
    forceKillTimer.unref();
  };
  const stop = (): void => {
    if (stopping) {
      return;
    }
    stopping = true;
    if (activeChild) {
      terminateChild(activeChild);
    }
  };
  const runOwnedChild = async (command: string[], cwd: string, phase: string): Promise<number> => {
    const child = Bun.spawn(command, {
      cwd,
      env: environment,
      stderr: 'inherit',
      stdout: 'inherit',
    });
    activeChild = child;
    if (stopping) {
      terminateChild(child);
    }
    const exitCode = await child.exited;
    if (forceKillTimer) {
      clearTimeout(forceKillTimer);
      forceKillTimer = undefined;
    }
    if (activeChild === child) {
      activeChild = undefined;
    }
    if (exitCode !== 0 && !stopping) {
      throw new Error(`${phase} failed with exit code ${exitCode}.`);
    }
    return exitCode;
  };

  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.once('exit', cleanupHome);

  try {
    await Promise.all([
      mkdir(environment.TMPDIR, { recursive: true }),
      mkdir(environment.XDG_CACHE_HOME, { recursive: true }),
      mkdir(environment.XDG_CONFIG_HOME, { recursive: true }),
      mkdir(environment.XDG_DATA_HOME, { recursive: true }),
    ]);
    if (stopping) {
      return 0;
    }
    if (built !== undefined) {
      return await runOwnedChild([path.join(built, 'bin', 'ai-usage-web')], temporaryHome, 'Demo server');
    }
    if (mode === 'prepare-only') {
      await runOwnedChild(
        ['bun', '--no-env-file', 'run', '--filter', '@ai-usage/design-system', 'build'],
        rootDirectory,
        'Demo design-system preparation',
      );
      if (stopping) {
        return 0;
      }
      await runOwnedChild(
        ['bun', '--no-env-file', 'run', '--cwd', 'apps/web', 'dev:prepare'],
        rootDirectory,
        'Demo web preparation',
      );
    }
    if (stopping) {
      return 0;
    }
    if (mode === 'prepare-only') {
      return 0;
    }
    return await runOwnedChild(
      ['bun', '--no-env-file', '--bun', 'vite', '--host', DEMO_HOST, '--port', String(DEMO_PORT), '--strictPort'],
      webDirectory,
      'Demo server',
    );
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    stop();
    if (activeChild?.exitCode === null) {
      await activeChild.exited;
    }
    if (forceKillTimer) {
      clearTimeout(forceKillTimer);
    }
    cleanupHome();
    process.removeListener('exit', cleanupHome);
  }
};

if (import.meta.main) {
  process.exitCode = await runWebDemo(parseDemoRunMode(process.argv.slice(2)));
}
