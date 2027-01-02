import { constants, type FSWatcher, watch } from 'node:fs';
import { copyFile, mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { buildPrograms } from './build-candidate';
import {
  createProductionSignalController,
  DEFAULT_FORCE_SHUTDOWN_MS,
  DEFAULT_SHUTDOWN_GRACE_MS,
  enginePortOptions,
  ownedCommand,
  type ProductionSupervisorChild,
  type ProductionSupervisorTermination,
  reapChildren,
  signalExitCode,
  spawnProductionChild,
  unreadSettings,
} from './start-production';

/**
 * The application from its sources, for who works on it:
 *
 * - `bun run dev`: the engine, the web server and Vite, which replaces the pages as they change.
 * - `bun run dev:engine`: the engine alone.
 * - `bun run dev:once`: the web server and Vite, for an engine that runs already or for none.
 *
 * A change of a crate builds the programs again. Only those that came out as another file are started again, so the engine
 * goes on through a change of the web server. Programs that cannot be built leave those that run as they are.
 */

const LOOPBACK_HOST = '127.0.0.1';
const DEFAULT_PAGES_PORT = '5173';
/** A save can be several changes of files. */
const SETTLING_MS = 50;
/** What decides about the programs beside the crates themselves. */
const BUILD_FILES: ReadonlySet<string> = new Set(['Cargo.lock', 'Cargo.toml', 'rust-toolchain.toml']);

type Environment = Readonly<Record<string, string>>;

interface Program {
  readonly environment: Environment;
  readonly name: string;
  readonly options: readonly string[];
}

interface Running {
  readonly child: ProductionSupervisorChild;
  /** Which file of cargo it is a copy of. */
  readonly source: string;
}

const tell = (message: string): void => {
  process.stderr.write(`${message}\n`);
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Counts the changes of the crates, for whoever wants to know of the next one. */
const watchCrates = (root: string) => {
  let count = 0;
  let next = Promise.withResolvers<void>();
  const changed = (): void => {
    count += 1;
    next.resolve();
    next = Promise.withResolvers();
  };
  const watchers: readonly FSWatcher[] = [
    watch(path.join(root, 'crates'), { recursive: true }, changed),
    watch(root, (_event, name) => {
      if (name !== null && BUILD_FILES.has(name)) {
        changed();
      }
    }),
  ];
  return {
    close: () => {
      for (const watcher of watchers) {
        watcher.close();
      }
    },
    count: () => count,
    after: async (known: number): Promise<void> => {
      if (count === known) {
        await next.promise;
      }
      await Bun.sleep(SETTLING_MS);
    },
  };
};

const stopAll = async (
  children: readonly ProductionSupervisorChild[],
  termination: ProductionSupervisorTermination,
): Promise<void> =>
  await reapChildren(
    children,
    'SIGTERM',
    { forceShutdownMs: DEFAULT_FORCE_SHUTDOWN_MS, shutdownGraceMs: DEFAULT_SHUTDOWN_GRACE_MS, termination },
    { wait: (milliseconds) => Bun.sleep(milliseconds) },
  );

const developPrograms = (root: string, programs: readonly Program[], termination: ProductionSupervisorTermination) => {
  const directory = path.join(root, '.output-build', 'dev', 'bin');
  const running = new Map<string, Running>();
  const expected = new Set<ProductionSupervisorChild>();

  const start = async ({ environment, name, options }: Program, executable: string): Promise<void> => {
    const { ino, mtimeMs, size } = await stat(executable);
    const source = `${ino} ${mtimeMs} ${size}`;
    const before = running.get(name);
    if (before?.source === source && before.child.isAlive()) {
      return;
    }
    // Not the file of cargo, which another build replaces: the engine starts its own program again for what it launches.
    const own = path.join(directory, name);
    await copyFile(executable, `${own}.partial`, constants.COPYFILE_FICLONE);
    if (before !== undefined) {
      tell(`${name} starts again.`);
      expected.add(before.child);
      await stopAll([before.child], termination);
    }
    await rename(`${own}.partial`, own);
    const role = name === 'ai-usage-web' ? 'web' : 'engine';
    const child = spawnProductionChild(role, ownedCommand(own, ...options), { cwd: root, env: environment });
    running.set(name, { child, source });
    child.exited.then((exitCode) => {
      if (!expected.has(child)) {
        tell(`${name} ended with code ${exitCode}. It starts again with the next change.`);
      }
    });
  };

  return {
    build: async (): Promise<void> => {
      let executables: ReadonlyMap<string, string>;
      try {
        const names = programs.map(({ name }) => name);
        executables = await buildPrograms(root, names, []);
      } catch (error) {
        tell(`${messageOf(error)} ${running.size > 0 ? 'What runs goes on. ' : ''}The next change builds again.`);
        return;
      }
      await mkdir(directory, { recursive: true });
      for (const [name, executable] of executables) {
        const program = programs.find((known) => known.name === name);
        if (program !== undefined) {
          await start(program, executable);
        }
      }
    },
    /** What runs, and is meant to end now. */
    end: (): readonly ProductionSupervisorChild[] => {
      const children = [...running.values()].map(({ child }) => child);
      for (const child of children) {
        expected.add(child);
      }
      return children;
    },
  };
};

/** What the pages are made of beside their sources, as for a build of them. */
const preparePages = async (root: string, environment: Environment): Promise<void> => {
  for (const command of [
    ['--filter', '@ai-usage/design-system', 'build'],
    ['--filter', '@ai-usage/api-client', 'build'],
    ['run', '--cwd', 'apps/web', 'dev:prepare'],
  ]) {
    const child = Bun.spawn(['bun', '--no-env-file', ...command], {
      cwd: root,
      env: environment,
      stderr: 'inherit',
      stdin: 'ignore',
      stdout: 'ignore',
    });
    const exitCode = await child.exited;
    if (exitCode !== 0) {
      throw new Error(`The pages could not be prepared: bun ${command.join(' ')} exited ${exitCode}.`);
    }
  }
};

const startPages = (root: string, environment: Environment, port: number): ProductionSupervisorChild =>
  spawnProductionChild(
    'web',
    ownedCommand(
      'bun',
      ...['--no-env-file', '--bun', 'vite', '--config', 'vite.static.config.ts'],
      ...['--host', LOOPBACK_HOST, '--port', String(port), '--strictPort'],
    ),
    { cwd: path.join(root, 'apps', 'web'), env: environment },
  );

const pagesPort = (requested = DEFAULT_PAGES_PORT): number => {
  const port = Number(requested);
  if (!(Number.isSafeInteger(port) && port > 0 && port <= 65_535 && String(port) === requested)) {
    throw new Error('PORT must be a canonical integer between 1 and 65535.');
  }
  return port;
};

/** A port for the web server that nobody has to know. It keeps it when it starts again. */
const freePort = (): number => {
  const listener = Bun.listen({ hostname: LOOPBACK_HOST, port: 0, socket: { data: () => undefined } });
  listener.stop(true);
  return listener.port;
};

export type DevelopmentRole = 'engine' | 'web';

export const developmentRoles = (args: readonly string[]): readonly DevelopmentRole[] => {
  const [only, ...others] = args;
  if (only === undefined) {
    return ['engine', 'web'];
  }
  if (others.length === 0 && (only === '--engine' || only === '--web')) {
    return [only === '--engine' ? 'engine' : 'web'];
  }
  throw new Error('Usage: bun tools/dev.ts [--engine|--web]');
};

/** Runs until a signal, or until the pages are no longer served. Answers the exit code. */
export const runDevelopment = async (
  root: string,
  roles: readonly DevelopmentRole[],
  inherited: NodeJS.ProcessEnv = process.env,
): Promise<number> => {
  const port = pagesPort(inherited.PORT);
  // The installation is the one of `bun run start`, whose engine the command line and the MCP server look for.
  const environment: Environment = Object.fromEntries(
    Object.entries({ ...inherited, AI_USAGE_ROOT_DIR: root }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  const unread = unreadSettings(root, environment);
  if (unread !== undefined) {
    tell(unread);
    return 1;
  }
  const isServed = roles.includes('web');
  const api = freePort();
  const every: Readonly<Record<DevelopmentRole, Program>> = {
    engine: { environment, name: 'ai-usage-engine', options: ['serve', ...enginePortOptions(environment)] },
    web: { environment: { ...environment, PORT: String(api) }, name: 'ai-usage-web', options: [] },
  };
  const termination = createProductionSignalController();
  const programs = developPrograms(
    root,
    roles.map((role) => every[role]),
    termination,
  );
  const crates = watchCrates(root);
  let pages: ProductionSupervisorChild | undefined;

  /** Answers how Vite ended. Without it there is no end. */
  const work = async (): Promise<number> => {
    let known = crates.count();
    const prepared = isServed ? preparePages(root, environment) : undefined;
    await Promise.all([prepared, programs.build()]);
    if (isServed) {
      const address = { ...environment, AI_USAGE_DEVELOPMENT_API: `http://${LOOPBACK_HOST}:${api}` };
      // That web server says itself that it listens and has no pages.
      tell(`The pages are at http://${LOOPBACK_HOST}:${port}/. The web server at port ${api} only answers them.`);
      pages = startPages(root, address, port);
    }
    const ended = pages?.exited ?? new Promise<never>(() => undefined);
    while (true) {
      const exitCode = await Promise.race([ended, crates.after(known)]);
      if (exitCode !== undefined) {
        return exitCode;
      }
      known = crates.count();
      await programs.build();
    }
  };
  try {
    const end = await Promise.race([work(), termination.first]);
    if (typeof end === 'string') {
      return signalExitCode(end);
    }
    tell(`Vite ended with code ${end}.`);
    return end === 0 ? 1 : end;
  } finally {
    crates.close();
    await stopAll([...programs.end(), ...(pages === undefined ? [] : [pages])], termination);
    termination.dispose();
  }
};

if (import.meta.main) {
  let exitCode = 1;
  try {
    exitCode = await runDevelopment(path.resolve(import.meta.dirname, '..'), developmentRoles(process.argv.slice(2)));
  } catch (error) {
    tell(messageOf(error));
  }
  // Cargo may still be at work for nobody.
  process.exit(exitCode);
}
