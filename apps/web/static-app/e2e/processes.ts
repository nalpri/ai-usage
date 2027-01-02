import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';

/** The programs of a candidate, in an installation that only they use. */

type Name = 'engine' | 'web';

/** Longer than a program should ever need, so that one that hangs fails its test. */
const LONGEST_MS = 20_000;
/** The web server then ends itself, and says that it ended well, with whatever is still open. */
const WEB_DRAIN_MS = 2000;

export const freePort = async (): Promise<number> => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  server.close();
  await once(server, 'close');
  if (address === null || typeof address === 'string') {
    throw new Error('The host gave no port.');
  }
  return address.port;
};

/** All that a program of the installation in `root` is given. */
export const environmentIn = (root: string, port: number): Readonly<Record<string, string>> => {
  const at = (name: string): string => path.join(root, name);
  return {
    AI_USAGE_DATABASE_PATH: at('store/usage.sqlite'),
    AI_USAGE_ENGINE_STATE_DIR: at('state'),
    AI_USAGE_HOME: at('home'),
    AI_USAGE_LOG_DIR: at('logs'),
    AI_USAGE_ROOT_DIR: at('installation'),
    AI_USAGE_TEMP_ROOT: at('temporary'),
    CODEX_HOME: at('home/.codex'),
    HOME: at('home'),
    // An engine tells of every run otherwise.
    LOG_LEVEL: 'error',
    PATH: at('programs'),
    PORT: String(port),
    TMPDIR: at('temporary'),
    TZ: 'Europe/Paris',
    XDG_CACHE_HOME: at('home/.cache'),
    XDG_CONFIG_HOME: at('home/.config'),
    XDG_DATA_HOME: at('home/.local/share'),
    XDG_STATE_HOME: at('home/.local/state'),
  };
};

/** Ends a program as its user does. It fails when the program ended before, or does not end well by itself. */
const stop = async (name: Name, program: ChildProcess): Promise<void> => {
  if (program.exitCode !== null || program.signalCode !== null) {
    throw new Error(`The ${name} ended by itself: ${program.signalCode ?? program.exitCode}.`);
  }
  const ended = once(program, 'exit');
  const begun = performance.now();
  program.kill('SIGTERM');
  const late = setTimeout(() => program.kill('SIGKILL'), LONGEST_MS);
  await ended;
  clearTimeout(late);
  if (program.exitCode !== 0) {
    throw new Error(`The ${name} did not end well: ${program.signalCode ?? program.exitCode}.`);
  }
  if (name === 'web' && performance.now() - begun >= WEB_DRAIN_MS) {
    throw new Error('The web server ended with something still open.');
  }
};

const until = async (isThere: () => boolean | Promise<boolean>, what: string): Promise<void> => {
  const deadline = Date.now() + LONGEST_MS;
  while (!(await isThere())) {
    if (Date.now() > deadline) {
      throw new Error(`${what} did not start.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

export class Processes {
  readonly #candidate: string;
  readonly #environment: Readonly<Record<string, string>>;
  readonly #root: string;
  readonly #running = new Map<Name, ChildProcess>();

  constructor(candidate: string, root: string, environment: Readonly<Record<string, string>>) {
    this.#candidate = candidate;
    this.#environment = environment;
    this.#root = root;
  }

  async startEngine(): Promise<void> {
    this.#start('engine', ['serve'], {});
    await until(() => existsSync(path.join(this.#root, 'state/rendezvous.json')), 'The engine');
  }

  async startWeb(mode: Readonly<Record<string, string>> = {}): Promise<void> {
    this.#start('web', [], mode);
    const isAnswering = async (): Promise<boolean> =>
      await fetch(`http://127.0.0.1:${this.#environment.PORT}/quotas`).then(
        (response) => response.ok,
        () => false,
      );
    await until(isAnswering, 'The web server');
  }

  async stop(name: Name): Promise<void> {
    const program = this.#running.get(name);
    if (program === undefined) {
      throw new Error(`The ${name} does not run.`);
    }
    this.#running.delete(name);
    await stop(name, program);
  }

  /** Ends whatever still runs, and then fails when one of them did not end well. */
  async stopAll(): Promise<void> {
    const ends: PromiseSettledResult<void>[] = [];
    // An engine that ends while the web server still reads the store does not end well.
    for (const name of ['web', 'engine'] as const) {
      if (this.#running.has(name)) {
        ends.push(...(await Promise.allSettled([this.stop(name)])));
      }
    }
    const failed = ends.find((end) => end.status === 'rejected');
    if (failed !== undefined) {
      throw failed.reason;
    }
  }

  #start(name: Name, args: readonly string[], mode: Readonly<Record<string, string>>): void {
    if (this.#running.has(name)) {
      throw new Error(`The ${name} runs already.`);
    }
    this.#running.set(
      name,
      spawn(path.join(this.#candidate, 'bin', `ai-usage-${name}`), args, {
        cwd: this.#root,
        env: { ...this.#environment, ...mode },
        stdio: ['ignore', 'ignore', 'inherit'],
      }),
    );
  }
}
