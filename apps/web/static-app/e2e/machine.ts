import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { UsageRowWithOptionalSource } from '@ai-usage/report-core/types';
import { createStore, publishReport, storeSessions, upgradeStore } from './report-fixture';
import { candidateDirectory, REPOSITORY_DIRECTORY, webCommand } from './web-program';

/**
 * A machine that nothing else uses: a home and an installation of their own, and the programs of a candidate that run in
 * them. Its Codex client and its `gh` are scripts that answer what a test wrote down, so nothing leaves the machine.
 */

export const ENGINES = ['Rust', 'TypeScript'] as const;
export type EngineKind = (typeof ENGINES)[number];

/** Longer than a program should ever need, so that one that hangs fails its test. */
const LONGEST_MS = 20_000;
/** The web server then ends itself, and says that it ended well, with whatever is still open. */
const WEB_DRAIN_MS = 2000;
/** It notes what it is asked, and does what `behaviour` says in its home. */
const CLIENT = path.join(REPOSITORY_DIRECTORY, 'crates/ai-usage-sources/tests/clients/client');
/** It does what the same `behaviour` says, and notes nothing by itself. A machine has none until a test asks for it. */
const GH = path.join(REPOSITORY_DIRECTORY, 'crates/ai-usage-web/tests/programs/gh');

const freePort = async (): Promise<number> => {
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

/** What the Codex client answers: this much of its weekly allowance is used. */
const answering = (usedPercent: number): string => {
  const account = { account: { email: 'person@example.test', planType: 'pro', type: 'chatgpt' } };
  const resetsAt = Math.floor(Date.now() / 1000) + 3 * 24 * 60 * 60;
  const limits = {
    accountId: 'account-one',
    rateLimits: {
      limitId: 'codex',
      planType: 'pro',
      primary: { resetsAt, usedPercent, windowDurationMins: 7 * 24 * 60 },
    },
  };
  const say = (id: number, result: unknown): string => `say '${JSON.stringify({ id, result })}'`;
  return ['ask', say(1, {}), 'ask', 'ask', say(2, account), 'ask', say(3, limits), 'ask'].join('\n');
};

/** Ends a program as its user does. It fails when the program ended before, or does not end well by itself. */
const stop = async (name: 'engine' | 'web', program: ChildProcess): Promise<void> => {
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

export class Machine {
  readonly origin: string;
  readonly #environment: Readonly<Record<string, string>>;
  readonly #programs = new Map<'engine' | 'web', ChildProcess>();
  readonly #root: string;
  readonly #storePath: string;

  private constructor(root: string, port: number) {
    const at = (name: string): string => path.join(root, name);
    this.#root = root;
    this.#storePath = at('store/usage.sqlite');
    this.origin = `http://127.0.0.1:${port}`;
    this.#environment = {
      AI_USAGE_DATABASE_PATH: this.#storePath,
      AI_USAGE_ENGINE_STATE_DIR: at('state'),
      AI_USAGE_HOME: at('home'),
      AI_USAGE_LOG_DIR: at('logs'),
      AI_USAGE_ROOT_DIR: at('installation'),
      AI_USAGE_TEMP_ROOT: at('temporary'),
      CODEX_HOME: at('home/.codex'),
      HOME: at('home'),
      // The TypeScript engine tells every step of a run otherwise.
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
  }

  static async create(): Promise<Machine> {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ai-usage-machine-')));
    const machine = new Machine(root, await freePort());
    for (const directory of ['home/.config/ai-usage', 'installation', 'programs', 'temporary']) {
      await mkdir(path.join(root, directory), { mode: 0o700, recursive: true });
    }
    await writeFile(
      path.join(root, 'home/.config/ai-usage/machine.json'),
      `${JSON.stringify({ id: '10000000-0000-4000-8000-000000000001', label: 'Machine one' })}\n`,
      { mode: 0o600 },
    );
    await symlink(CLIENT, path.join(root, 'programs/codex'));
    await writeFile(path.join(root, 'home/tools'), `PATH='${process.env.PATH ?? ''}'\n`);
    return machine;
  }

  /**
   * From now on there is a `gh`, which finds these pull requests. The Codex client reads the same `behaviour`, so no
   * engine may run beside it.
   */
  async ghFinds(pullRequests: readonly { readonly number: number; readonly url: string }[]): Promise<void> {
    await this.#codexDoes(`printf '%s\\n' "$*" >> "$HOME/lookups"; echo '${JSON.stringify(pullRequests)}'`);
    const program = path.join(this.#root, 'programs/gh');
    if (!existsSync(program)) {
      await symlink(GH, program);
    }
  }

  /** What `gh` was asked, each time that it was started. */
  async ghQuestions(): Promise<readonly string[]> {
    const notes = path.join(this.#root, 'home/lookups');
    return existsSync(notes) ? (await readFile(notes, 'utf8')).trim().split('\n') : [];
  }

  /** From now on the Codex client tells this much of its weekly allowance. */
  async codexUses(usedPercent: number): Promise<void> {
    await this.#codexDoes(answering(usedPercent));
  }

  /** From now on the Codex client ends before it tells anything. */
  async codexFails(): Promise<void> {
    await this.#codexDoes('exit 3');
  }

  /** From now on the Codex client tells nothing, and does not end by itself. */
  async codexHangs(): Promise<void> {
    await this.#codexDoes('stay');
  }

  /** How often the Codex client was started. */
  async codexStarts(): Promise<number> {
    const notes = path.join(this.#root, 'home/processes');
    return existsSync(notes) ? (await readFile(notes, 'utf8')).trim().split('\n').length : 0;
  }

  /** A store that has no report yet. */
  async createStore(): Promise<void> {
    await createStore(this.#storePath, new Date());
  }

  /** The store as a later version of the application leaves it. */
  upgradeStore(): void {
    upgradeStore(this.#storePath);
  }

  /** Sessions of now that the engine has not published yet. */
  async collect(sessions: (now: Date) => readonly UsageRowWithOptionalSource[]): Promise<void> {
    const now = new Date();
    await storeSessions(this.#storePath, now, sessions(now));
  }

  /** Publishes a report of now. The one before, if there is one, can be read until `expiresAt` of its own publication. */
  async publish(
    revision: string,
    sessions: (now: Date) => readonly UsageRowWithOptionalSource[],
    expiresAt?: Date,
  ): Promise<void> {
    const now = new Date();
    await publishReport({
      dbPath: this.#storePath,
      ...(expiresAt === undefined ? {} : { expiresAt }),
      now,
      revision,
      sessions: sessions(now),
    });
  }

  async startEngine(kind: EngineKind): Promise<void> {
    const command: readonly [string, ...string[]] =
      kind === 'Rust'
        ? [path.join(candidateDirectory(), 'bin/ai-usage-engine')]
        : [process.execPath, '--no-env-file', path.join(REPOSITORY_DIRECTORY, 'apps/usage-engine/src/main.ts')];
    this.#start('engine', [...command, 'serve']);
    await until(() => existsSync(path.join(this.#root, 'state/rendezvous.json')), `The ${kind} engine`);
  }

  async stopEngine(): Promise<void> {
    await this.#stop('engine');
  }

  /** On the same port each time, as the pages that are open expect it. */
  async startWeb(): Promise<void> {
    this.#start('web', webCommand());
    const isAnswering = async (): Promise<boolean> =>
      await fetch(`${this.origin}/quotas`).then(
        (response) => response.ok,
        () => false,
      );
    await until(isAnswering, 'The web server');
  }

  async stopWeb(): Promise<void> {
    await this.#stop('web');
  }

  async dispose(): Promise<void> {
    const ends: PromiseSettledResult<void>[] = [];
    // An engine that ends while the web server still reads the store does not end well.
    for (const name of ['web', 'engine'] as const) {
      const program = this.#programs.get(name);
      if (program !== undefined) {
        ends.push(...(await Promise.allSettled([stop(name, program)])));
      }
    }
    await rm(this.#root, { force: true, recursive: true });
    const failed = ends.find((end) => end.status === 'rejected');
    if (failed !== undefined) {
      throw failed.reason;
    }
  }

  async #codexDoes(behaviour: string): Promise<void> {
    await writeFile(path.join(this.#root, 'home/behaviour'), behaviour);
  }

  #start(name: 'engine' | 'web', [program, ...args]: readonly string[]): void {
    if (program === undefined || this.#programs.has(name)) {
      throw new Error(`The ${name} runs already.`);
    }
    this.#programs.set(
      name,
      spawn(program, args, { cwd: this.#root, env: this.#environment, stdio: ['ignore', 'ignore', 'inherit'] }),
    );
  }

  async #stop(name: 'engine' | 'web'): Promise<void> {
    const program = this.#programs.get(name);
    if (program === undefined) {
      throw new Error(`The ${name} does not run.`);
    }
    this.#programs.delete(name);
    await stop(name, program);
  }
}
