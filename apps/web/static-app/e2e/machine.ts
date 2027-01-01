import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DelegationReviewResult } from '@ai-usage/report-core/delegation-contracts';
import type { UsageRowWithOptionalSource } from '@ai-usage/report-core/types';
import { createStore, LOCAL_MACHINE, publishReport, storeSessions, upgradeStore } from './report-fixture';
import { passProducers } from './skills-fixture';
import { candidateDirectory, REPOSITORY_DIRECTORY, webCommand } from './web-program';
import { type CommandRecord, followTasks, recordOf, type TaskOf } from './work-fixture';

/**
 * A machine that nothing else uses: a home and an installation of their own, and the programs of a candidate that run in
 * them. Its clients and its `gh` are scripts that answer what a test wrote down, so nothing leaves the machine.
 */

export const ENGINES = ['Rust', 'TypeScript'] as const;
export type EngineKind = (typeof ENGINES)[number];

/** The identity in the settings of the machine. */
const MACHINE_ID = '10000000-0000-4000-8000-000000000001';
const LONG_AGO = new Date('2026-01-01T00:00:00.000Z');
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

/** What the Codex client tells of its allowance: this much of the week is used, and nothing is paid with credits. */
export const codexLimits = (usedPercent: number): Readonly<Record<string, unknown>> => ({
  accountId: 'account-one',
  ordinaryUsageAllowed: true,
  rateLimits: {
    credits: { hasCredits: false, unlimited: false },
    limitId: 'codex',
    normalModelSlug: null,
    planType: 'pro',
    primary: {
      resetsAt: Math.floor(Date.now() / 1000) + 3 * 24 * 60 * 60,
      usedPercent,
      windowDurationMins: 7 * 24 * 60,
    },
    rateLimitReachedType: null,
    secondary: null,
    spendControlReached: false,
  },
  rateLimitsByLimitId: null,
});

const says = (message: Readonly<Record<string, unknown>>): string => `say '${JSON.stringify(message)}'`;

/** What the Codex client answers to who asks for its account and its allowance. */
const answering = (usedPercent: number): readonly string[] => [
  'ask',
  says({ id: 1, result: {} }),
  'ask',
  'ask',
  says({ id: 2, result: { account: { email: 'person@example.test', planType: 'pro', type: 'chatgpt' } } }),
  'ask',
  says({ id: 3, result: codexLimits(usedPercent) }),
];

/** What Codex reviews with. */
export const REVIEWER = 'gpt-5.4';
/** What an engine has Codex turn off before it reviews. */
const TURNED_OFF = [
  'apps',
  'browser_use',
  'computer_use',
  'goals',
  'hooks',
  'image_generation',
  'memories',
  'multi_agent',
  'plugins',
  'shell_tool',
];

/** What the Codex client does when it reviews: it confirms what it may do, and goes on until it is told to stop. */
const reviewing = (): readonly string[] => [
  `case "$1" in`,
  `--version) say 'codex-cli 0.164.0'; exit ;;`,
  `login) say 'Logged in using ChatGPT'; exit ;;`,
  'esac',
  ...answering(20),
  // Nothing more is asked of a client that only tells its allowance.
  'ask || exit 0',
  says({
    id: 4,
    result: {
      config: {
        features: Object.fromEntries(TURNED_OFF.map((feature) => [feature, false])),
        project_doc_max_bytes: 0,
        web_search: 'disabled',
      },
    },
  }),
  'ask',
  says({
    id: 5,
    result: {
      approvalPolicy: 'never',
      model: REVIEWER,
      modelProvider: 'openai',
      sandbox: { networkAccess: false, type: 'readOnly' },
      thread: { id: 'thread-one' },
    },
  }),
  'ask',
  says({ id: 6, result: { data: [], nextCursor: null } }),
  'ask',
  says({ id: 7, result: { turn: { id: 'turn-one' } } }),
  'ask || exit 0',
  says({ id: 8, result: {} }),
  says({
    method: 'turn/completed',
    params: { threadId: 'thread-one', turn: { id: 'turn-one', status: 'interrupted' } },
  }),
];

/** What Claude Code tells that it can be asked for. An engine needs all of it to be sure that it only reads. */
const CLAUDE_OPTIONS = [
  '--print',
  '--output-format',
  '--verbose',
  '--session-id',
  '--setting-sources',
  '--tools',
  '--strict-mcp-config',
  '--permission-mode',
  '--allowedTools',
  '--disallowedTools',
  '--model',
  '--effort',
  '--safe-mode',
];

/**
 * What Claude Code does with a review: it says that it has begun, waits until the test lets it go, and hands this in. Nobody
 * is signed in to Codex then.
 */
const handingIn = (review: DelegationReviewResult): readonly string[] => {
  const ofSession = { session_id: 'session-one' };
  return [
    `case "$(basename "$0") $*" in`,
    `'claude --version') say '2.1.306 (Claude Code)'; exit ;;`,
    `'claude --help') say '${CLAUDE_OPTIONS.join(' ')}'; exit ;;`,
    `'claude auth status') ${says({ authMethod: 'claude.ai', loggedIn: true })}; exit ;;`,
    'codex*) exit 3 ;;',
    'esac',
    // Also one that nobody gives anything to read is counted.
    'echo $$ >> "$HOME/reviewers"',
    'cat > /dev/null',
    says({ ...ofSession, subtype: 'init', type: 'system' }),
    // Whoever takes the file is the one that goes.
    'until rm "$HOME/go" 2> /dev/null; do [ -d "$HOME" ] || exit 9; sleep 0.05; done',
    says({
      ...ofSession,
      is_error: false,
      num_turns: 4,
      result: JSON.stringify(review),
      subtype: 'success',
      type: 'result',
      usage: { cache_read_input_tokens: 50, input_tokens: 1000, output_tokens: 200 },
    }),
  ];
};

/** Who wrote the commits of a checkout. */
const AUTHOR = {
  GIT_AUTHOR_EMAIL: 'person@example.test',
  GIT_AUTHOR_NAME: 'Person',
  GIT_COMMITTER_EMAIL: 'person@example.test',
  GIT_COMMITTER_NAME: 'Person',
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
  /** All that a program of the machine is given. */
  readonly environment: Readonly<Record<string, string>>;
  readonly home: string;
  readonly origin: string;
  readonly #programs = new Map<'engine' | 'web', ChildProcess>();
  readonly #root: string;
  readonly #storePath: string;

  private constructor(root: string, port: number) {
    const at = (name: string): string => path.join(root, name);
    this.#root = root;
    this.home = at('home');
    this.#storePath = at('store/usage.sqlite');
    this.origin = `http://127.0.0.1:${port}`;
    this.environment = {
      AI_USAGE_DATABASE_PATH: this.#storePath,
      AI_USAGE_ENGINE_STATE_DIR: at('state'),
      AI_USAGE_HOME: this.home,
      AI_USAGE_LOG_DIR: at('logs'),
      AI_USAGE_ROOT_DIR: at('installation'),
      AI_USAGE_TEMP_ROOT: at('temporary'),
      CODEX_HOME: at('home/.codex'),
      HOME: this.home,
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

  static async create(parent = tmpdir()): Promise<Machine> {
    const root = await realpath(await mkdtemp(path.join(parent, 'ai-usage-machine-')));
    const machine = new Machine(root, await freePort());
    for (const directory of ['home/.config/ai-usage', 'installation', 'programs', 'temporary']) {
      await mkdir(path.join(root, directory), { mode: 0o700, recursive: true });
    }
    await writeFile(
      path.join(root, 'home/.config/ai-usage/machine.json'),
      `${JSON.stringify({ id: MACHINE_ID, label: 'Machine one' })}\n`,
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
    await this.#clientsDo(`printf '%s\\n' "$*" >> "$HOME/lookups"; echo '${JSON.stringify(pullRequests)}'`);
    const program = path.join(this.#root, 'programs/gh');
    if (!existsSync(program)) {
      await symlink(GH, program);
    }
  }

  /** What `gh` was asked, each time that it was started. */
  async ghQuestions(): Promise<readonly string[]> {
    return await this.#noted('lookups');
  }

  /** From now on the Codex client tells this much of its weekly allowance. */
  async codexUses(usedPercent: number): Promise<void> {
    await this.#clientsDo(...answering(usedPercent), 'ask');
  }

  /** From now on the Codex client ends before it tells anything. */
  async codexFails(): Promise<void> {
    await this.#clientsDo('exit 3');
  }

  /** From now on the Codex client tells nothing, and does not end by itself. */
  async codexHangs(): Promise<void> {
    await this.#clientsDo('stay');
  }

  /** From now on the Codex client reviews what an engine gives it, until the engine tells it to stop. */
  async codexReviews(): Promise<void> {
    await this.#clientsDo(...reviewing(), 'ask');
  }

  /** How often the Codex client was started. */
  async codexStarts(): Promise<number> {
    return (await this.#noted('processes')).length;
  }

  /** From now on there is a Claude Code that is signed in. It hands this in for a review, once `claudeEnds` lets it. */
  async claudeReviews(review: DelegationReviewResult): Promise<void> {
    await this.#clientsDo(...handingIn(review));
    await symlink(CLIENT, path.join(this.#root, 'programs/claude'));
  }

  /** Lets one review of Claude Code end: the one that it makes, or else the next one. */
  async claudeEnds(): Promise<void> {
    await writeFile(path.join(this.home, 'go'), '');
  }

  /** The process of each Claude Code that was given a review, in the order in which they began. */
  async claudeReviewers(): Promise<readonly number[]> {
    return (await this.#noted('reviewers')).map(Number);
  }

  /** What the operator writes in the settings. The machine is then the one of the fixtures. */
  async configure(settings: Readonly<Record<string, unknown>>): Promise<void> {
    for (const [name, value] of [
      ['machine.json', LOCAL_MACHINE],
      ['config.json', settings],
    ] as const) {
      await writeFile(path.join(this.#root, 'home/.config/ai-usage', name), `${JSON.stringify(value)}\n`, {
        mode: 0o600,
      });
    }
  }

  /** The settings as they are in their file. */
  async settings(): Promise<unknown> {
    return JSON.parse(await readFile(path.join(this.#root, 'home/.config/ai-usage/config.json'), 'utf8'));
  }

  /** A checkout of two commits, which the programs of the machine can read. */
  async checkout(): Promise<string> {
    const git = Bun.which('git');
    if (git === null) {
      throw new Error('There is no git.');
    }
    await symlink(git, path.join(this.#root, 'programs/git'));
    const directory = path.join(this.#root, 'home/atlas');
    await mkdir(directory);
    // Neither the settings of who runs the test nor their hooks have a say here.
    const env = {
      ...AUTHOR,
      GIT_CONFIG_NOSYSTEM: '1',
      HOME: path.join(this.#root, 'home'),
      PATH: process.env.PATH ?? '',
    };
    const run = async (...args: readonly string[]): Promise<void> => {
      await promisify(execFile)(git, [...args], { cwd: directory, env });
    };
    await run('init', '--quiet', '--initial-branch', 'main');
    for (const line of ['export const tokens = 1;', 'export const tokens = 2;']) {
      await writeFile(path.join(directory, 'parser.ts'), `${line}\n`);
      await run('add', 'parser.ts');
      await run('commit', '--quiet', '--message', 'Keep the last token once');
    }
    return directory;
  }

  /** Puts into the store what a fixture has of now. */
  async store(fixture: (dbPath: string, now: Date) => Promise<void>): Promise<void> {
    await fixture(this.#storePath, new Date());
  }

  /** A store that has no report yet. */
  async createStore(): Promise<void> {
    await createStore(this.#storePath, new Date());
  }

  /** Each producer has just read every history, and found no use of a Skill. */
  async passProducers(): Promise<void> {
    await passProducers(this.#storePath, new Date());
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

  /** Tasks that the operator follows. */
  async follow(tasks: readonly TaskOf[]): Promise<void> {
    await followTasks(this.#storePath, new Date(), tasks, MACHINE_ID);
  }

  /** What the store has of a command that a page sent. */
  recordOf(commandId: string): CommandRecord {
    return recordOf(this.#storePath, commandId);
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
  async startWeb(mode: Readonly<Record<string, string>> = {}): Promise<void> {
    this.#start('web', webCommand(), mode);
    const isAnswering = async (): Promise<boolean> =>
      await fetch(`${this.origin}/quotas`).then(
        (response) => response.ok,
        () => false,
      );
    await until(isAnswering, 'The web server');
  }

  /** The same, as a demo. All that the operator has is beside it, and named to it. */
  async startDemo(): Promise<void> {
    await this.startWeb({ VITE_AI_USAGE_DEMO: '1' });
  }

  async stopWeb(): Promise<void> {
    await this.#stop('web');
  }

  /**
   * Each file that the operator has, with what is in it and when it was last written and read. The log of events is left
   * out, which every server writes. Each file then looks as if nobody had read it since it was written, so that the next
   * read is noted. Many a disk is mounted without that: this fails there, since it could not tell whether one was read.
   */
  async belongings(): Promise<readonly string[]> {
    const entries = await readdir(this.#root, { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
    const told = files
      .filter((file) => !file.startsWith(this.environment.AI_USAGE_LOG_DIR ?? ''))
      .sort()
      .map(async (file) => {
        const { atimeMs, mtimeMs, size } = await stat(file);
        await utimes(file, LONG_AGO, LONG_AGO);
        const content = new Bun.CryptoHasher('sha256').update(await readFile(file)).digest('hex');
        if (size > 0 && (await stat(file)).atimeMs === LONG_AGO.getTime()) {
          throw new Error(`The file system of ${this.#root} does not note when a file is read.`);
        }
        await utimes(file, LONG_AGO, LONG_AGO);
        return `${path.relative(this.#root, file)} ${content} written ${mtimeMs} read ${atimeMs}`;
      });
    return await Promise.all(told);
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

  /** Every client of the machine does what is written there. */
  async #clientsDo(...behaviour: readonly string[]): Promise<void> {
    await writeFile(path.join(this.#root, 'home/behaviour'), behaviour.join('\n'));
  }

  /** The lines that the scripts left in this file of their home. */
  async #noted(name: string): Promise<readonly string[]> {
    const notes = path.join(this.home, name);
    return existsSync(notes) ? (await readFile(notes, 'utf8')).trim().split('\n') : [];
  }

  #start(
    name: 'engine' | 'web',
    [program, ...args]: readonly string[],
    mode: Readonly<Record<string, string>> = {},
  ): void {
    if (program === undefined || this.#programs.has(name)) {
      throw new Error(`The ${name} runs already.`);
    }
    this.#programs.set(
      name,
      spawn(program, args, {
        cwd: this.#root,
        env: { ...this.environment, ...mode },
        stdio: ['ignore', 'ignore', 'inherit'],
      }),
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
