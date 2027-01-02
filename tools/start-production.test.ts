import { describe, expect, test } from 'bun:test';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createProductionEnvironment,
  createProductionSupervisorCommands,
  type ProductionSupervisorChild,
  type ProductionSupervisorDependencies,
  spawnProductionChild,
  superviseProduction,
  waitForEngineReady,
} from './start-production';

const never = new Promise<never>(() => undefined);
const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const developmentRuntimeEnvironmentKeys = [
  'AI_USAGE_CODEX_FIXTURE_LOG',
  'AI_USAGE_DATABASE_PATH',
  'AI_USAGE_ENGINE_INSTANCE_ID',
  'AI_USAGE_ENGINE_PORT',
  'AI_USAGE_ENGINE_STATE_DIR',
  'AI_USAGE_HOME',
  'AI_USAGE_LOG_DIR',
  'AI_USAGE_PERF',
  'AI_USAGE_ROOT_DIR',
  'AI_USAGE_TEMP_ROOT',
  'BROWSER',
  'CI',
  'HOME',
  'HOST',
  'NO_COLOR',
  'PORT',
  'TMPDIR',
  'TZ',
  'VITE_AI_USAGE_DEMO',
  'VITE_AI_USAGE_E2E',
  'XDG_CACHE_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
] as const;

const fixtureSignalExitCode = (signal: NodeJS.Signals): number => {
  if (signal === 'SIGKILL') {
    return 137;
  }
  return signal === 'SIGINT' ? 130 : 143;
};

class FixtureChild implements ProductionSupervisorChild {
  readonly observedSignals: NodeJS.Signals[] = [];
  readonly pid: number;
  exitCode: number | null = null;
  readonly exited: Promise<number>;
  private finishExit: ((exitCode: number) => void) | undefined;
  private readonly ignoreGracefulSignals: boolean;
  private readonly surviveSigkill: boolean;

  constructor(pid: number, options: { ignoreGracefulSignals?: boolean; surviveSigkill?: boolean } = {}) {
    this.pid = pid;
    this.ignoreGracefulSignals = options.ignoreGracefulSignals ?? false;
    this.surviveSigkill = options.surviveSigkill ?? false;
    this.exited = new Promise((resolve) => {
      this.finishExit = resolve;
    });
  }

  complete(exitCode: number): void {
    if (this.exitCode !== null) {
      return;
    }
    this.exitCode = exitCode;
    this.finishExit?.(exitCode);
  }

  isAlive(): boolean {
    return this.exitCode === null;
  }

  signal(signal: NodeJS.Signals): void {
    this.observedSignals.push(signal);
    if ((signal === 'SIGKILL' && !this.surviveSigkill) || (signal !== 'SIGKILL' && !this.ignoreGracefulSignals)) {
      this.complete(fixtureSignalExitCode(signal));
    }
  }
}

interface FixtureDependencies {
  readonly dependencies: ProductionSupervisorDependencies;
  readonly diagnostics: string[];
  readonly engine: FixtureChild;
  readonly spawnedRoles: string[];
  readonly web: FixtureChild;
}

const fixtureDependencies = (
  options: {
    engineSpawnError?: Error;
    engine?: FixtureChild;
    ready?: Promise<void>;
    spawnWebError?: Error;
    web?: FixtureChild;
  } = {},
): FixtureDependencies => {
  const engine = options.engine ?? new FixtureChild(4101);
  const web = options.web ?? new FixtureChild(4102);
  const diagnostics: string[] = [];
  const spawnedRoles: string[] = [];
  return {
    dependencies: {
      spawn: (role) => {
        spawnedRoles.push(role);
        if (role === 'engine' && options.engineSpawnError) {
          throw options.engineSpawnError;
        }
        if (role === 'web' && options.spawnWebError) {
          throw options.spawnWebError;
        }
        return role === 'engine' ? engine : web;
      },
      wait: (milliseconds) => Bun.sleep(milliseconds),
      waitForEngineReady: () => options.ready ?? Promise.resolve(),
      writeDiagnostic: (message) => diagnostics.push(message),
    },
    diagnostics,
    engine,
    spawnedRoles,
    web,
  };
};

const runFixture = (
  fixture: FixtureDependencies,
  options: {
    first?: Promise<NodeJS.Signals>;
    forceShutdownMs?: number;
    forced?: Promise<NodeJS.Signals>;
    shutdownGraceMs?: number;
  } = {},
): Promise<number> =>
  superviseProduction(
    {
      commands: { engine: ['engine'], web: ['web'] },
      environment: { PATH: '/fixture/bin' },
      forceShutdownMs: options.forceShutdownMs ?? 50,
      rootDirectory: '/fixture/root',
      shutdownGraceMs: options.shutdownGraceMs ?? 20,
      termination: {
        first: options.first ?? never,
        forced: options.forced ?? never,
      },
    },
    fixture.dependencies,
  );

describe('production supervisor', () => {
  test('starts web only after authenticated engine readiness and stops both on SIGTERM', async () => {
    let reportReady: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => {
      reportReady = resolve;
    });
    let terminate: ((signal: NodeJS.Signals) => void) | undefined;
    const first = new Promise<NodeJS.Signals>((resolve) => {
      terminate = resolve;
    });
    const fixture = fixtureDependencies({ ready });
    const running = runFixture(fixture, { first });

    await Bun.sleep(0);
    expect(fixture.spawnedRoles).toEqual(['engine']);
    reportReady?.();
    await Bun.sleep(0);
    expect(fixture.spawnedRoles).toEqual(['engine', 'web']);
    terminate?.('SIGTERM');

    expect(await running).toBe(143);
    expect(fixture.engine.observedSignals).toEqual(['SIGTERM']);
    expect(fixture.web.observedSignals).toEqual(['SIGTERM']);
  });

  test('reports engine startup failure without spawning web', async () => {
    const engine = new FixtureChild(4201);
    const fixture = fixtureDependencies({ engine, ready: never });
    const running = runFixture(fixture);
    engine.complete(7);

    expect(await running).toBe(7);
    expect(fixture.spawnedRoles).toEqual(['engine']);
    expect(fixture.diagnostics).toEqual(['Production engine exited first with code 7.']);
  });

  test('reports an engine spawn failure without exposing its cause', async () => {
    const fixture = fixtureDependencies({ engineSpawnError: new Error('/private/engine/path') });

    expect(await runFixture(fixture)).toBe(1);
    expect(fixture.spawnedRoles).toEqual(['engine']);
    expect(fixture.diagnostics).toEqual(['Production engine failed to start.']);
  });

  test('stops the engine when authenticated readiness fails', async () => {
    const fixture = fixtureDependencies({ ready: Promise.reject(new Error('fixture token')) });

    expect(await runFixture(fixture)).toBe(1);
    expect(fixture.spawnedRoles).toEqual(['engine']);
    expect(fixture.engine.observedSignals).toEqual(['SIGTERM']);
    expect(fixture.diagnostics).toEqual(['Production engine readiness failed.']);
  });

  test('forwards a startup signal without ever spawning web', async () => {
    const fixture = fixtureDependencies({ ready: never });

    expect(await runFixture(fixture, { first: Promise.resolve('SIGINT') })).toBe(130);
    expect(fixture.spawnedRoles).toEqual(['engine']);
    expect(fixture.engine.observedSignals).toEqual(['SIGINT']);
  });

  test('maps an unexpected clean engine exit to supervisor failure', async () => {
    const engine = new FixtureChild(4251);
    const fixture = fixtureDependencies({ engine, ready: never });
    const running = runFixture(fixture);
    engine.complete(0);

    expect(await running).toBe(1);
    expect(fixture.diagnostics).toEqual(['Production engine exited first with code 0.']);
  });

  test('reaps engine when web startup throws', async () => {
    const fixture = fixtureDependencies({ spawnWebError: new Error('private fixture path') });

    expect(await runFixture(fixture)).toBe(1);
    expect(fixture.engine.observedSignals).toEqual(['SIGTERM']);
    expect(fixture.diagnostics).toEqual(['Production web failed to start.']);
  });

  test('stops the sibling and preserves the first crashing child exit code', async () => {
    const engineFailure = fixtureDependencies();
    const engineRun = runFixture(engineFailure);
    await Bun.sleep(0);
    engineFailure.engine.complete(9);
    expect(await engineRun).toBe(9);
    expect(engineFailure.web.observedSignals).toEqual(['SIGTERM']);
    expect(engineFailure.diagnostics).toEqual(['Production engine exited first with code 9.']);

    const webFailure = fixtureDependencies();
    const webRun = runFixture(webFailure);
    await Bun.sleep(0);
    webFailure.web.complete(11);
    expect(await webRun).toBe(11);
    expect(webFailure.engine.observedSignals).toEqual(['SIGTERM']);
    expect(webFailure.diagnostics).toEqual(['Production web exited first with code 11.']);
  });

  test('forces and reaps non-cooperative children at the bounded deadline', async () => {
    const engine = new FixtureChild(4301, { ignoreGracefulSignals: true });
    const web = new FixtureChild(4302, { ignoreGracefulSignals: true });
    const fixture = fixtureDependencies({ engine, web });

    expect(await runFixture(fixture, { first: Promise.resolve('SIGINT'), shutdownGraceMs: 1 })).toBe(130);
    expect(engine.observedSignals).toEqual(['SIGINT', 'SIGKILL']);
    expect(web.observedSignals).toEqual(['SIGINT', 'SIGKILL']);
    expect(engine.isAlive()).toBe(false);
    expect(web.isAlive()).toBe(false);
  });

  test('lets a second signal force shutdown before the graceful deadline', async () => {
    const engine = new FixtureChild(4351, { ignoreGracefulSignals: true });
    const web = new FixtureChild(4352, { ignoreGracefulSignals: true });
    const fixture = fixtureDependencies({ engine, web });

    expect(
      await runFixture(fixture, {
        first: Promise.resolve('SIGTERM'),
        forced: Promise.resolve('SIGINT'),
        shutdownGraceMs: 10_000,
      }),
    ).toBe(143);
    expect(engine.observedSignals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(web.observedSignals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  test('turns an unproven forced cleanup into a supervisor failure', async () => {
    const engine = new FixtureChild(4401, { ignoreGracefulSignals: true, surviveSigkill: true });
    const fixture = fixtureDependencies({ engine });

    expect(
      await runFixture(fixture, {
        first: Promise.resolve('SIGTERM'),
        forceShutdownMs: 1,
        shutdownGraceMs: 1,
      }),
    ).toBe(1);
    expect(fixture.diagnostics).toEqual(['Production child cleanup failed.']);
  });

  test('kills and reaps a detached process group with a signal-resistant grandchild', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'plan052-production-supervisor-'));
    const pidFile = path.join(root, 'pids.json');
    const fixtureScript = path.join(import.meta.dir, 'fixtures', 'production-supervisor-child.ts');
    const web = new FixtureChild(4502);
    let webSpawned = false;
    let terminate: ((signal: NodeJS.Signals) => void) | undefined;
    const first = new Promise<NodeJS.Signals>((resolve) => {
      terminate = resolve;
    });
    const environment = {
      PATH: process.env.PATH ?? '',
      PLAN052_SUPERVISOR_PID_FILE: pidFile,
    };
    const dependencies: ProductionSupervisorDependencies = {
      spawn: (role, command, options) => {
        if (role === 'web') {
          webSpawned = true;
          return web;
        }
        return spawnProductionChild(role, command, options);
      },
      wait: (milliseconds) => Bun.sleep(milliseconds),
      waitForEngineReady: async () => {
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
          if (await Bun.file(pidFile).exists()) {
            return;
          }
          await Bun.sleep(5);
        }
        throw new Error('Process-group fixture did not publish its PIDs.');
      },
      writeDiagnostic: () => undefined,
    };
    let pids: { grandchild: number; parent: number } | undefined;
    try {
      const running = superviseProduction(
        {
          commands: {
            engine: [process.execPath, '--no-env-file', fixtureScript, 'parent'],
            web: ['in-memory-web'],
          },
          environment,
          forceShutdownMs: 2000,
          rootDirectory: root,
          shutdownGraceMs: 10,
          termination: { first, forced: never },
        },
        dependencies,
      );
      const webDeadline = Date.now() + 2000;
      while (!webSpawned && Date.now() < webDeadline) {
        await Bun.sleep(5);
      }
      expect(webSpawned).toBe(true);
      pids = JSON.parse(await readFile(pidFile, 'utf8')) as { grandchild: number; parent: number };
      terminate?.('SIGTERM');
      expect(await running).toBe(143);

      for (const pid of [pids.parent, pids.grandchild]) {
        expect(() => process.kill(pid, 0)).toThrow();
      }
    } finally {
      for (const pid of pids ? [pids.parent, pids.grandchild] : []) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // The expected supervisor path already reaped the owned fixture group.
        }
      }
      await rm(root, { force: true, recursive: true });
    }
  });

  /**
   * Both children run in their own process groups, so a supervisor killed
   * without its graceful stop (SIGKILL, an OOM kill) reaches neither: each
   * must exit with its parent rather than keep the writer lock or the port.
   */
  test.each([
    ['built', 'start-production.ts', ['.output-build/app/bin/ai-usage-engine', '.output-build/app/bin/ai-usage-web']],
    ['TypeScript', 'start-production-typescript.ts', ['apps/usage-engine/src/main.ts', 'apps/web/start.mjs']],
  ] as const)(
    'the %s engine and web commands exit when the supervisor is killed',
    async (_name, commandsOf, programs) => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'production-supervisor-orphans-'));
      const isAlive = (processId: number): boolean => {
        try {
          process.kill(processId, 0);
          return true;
        } catch {
          return false;
        }
      };
      const pids = new Map<'engine' | 'web', number>();
      try {
        // Stand-ins at the paths the production commands run: each publishes its PID and idles.
        const stub = (role: 'engine' | 'web') =>
          `await Bun.write(${JSON.stringify(path.join(root, `${role}.pid`))}, String(process.pid));\nsetInterval(() => undefined, 1000);\n`;
        for (const [index, role] of (['engine', 'web'] as const).entries()) {
          const program = path.join(root, programs[index] ?? '');
          await mkdir(path.dirname(program), { recursive: true });
          await writeFile(program, `#!${process.execPath}\n${stub(role)}`, { mode: 0o755 });
        }
        const supervisorPath = path.join(root, 'supervisor.ts');
        await writeFile(
          supervisorPath,
          `import { spawnProductionChild } from ${JSON.stringify(path.join(import.meta.dir, 'start-production.ts'))};
import { createProductionSupervisorCommands } from ${JSON.stringify(path.join(import.meta.dir, commandsOf))};
const commands = createProductionSupervisorCommands(${JSON.stringify(root)}, {});
const options = { cwd: ${JSON.stringify(root)}, env: { PATH: process.env.PATH ?? '' } };
spawnProductionChild('engine', commands.engine, options);
spawnProductionChild('web', commands.web, options);
setInterval(() => undefined, 1000);
`,
        );
        const supervisor = Bun.spawn([process.execPath, '--no-env-file', supervisorPath], {
          stderr: 'inherit',
          stdin: 'ignore',
          stdout: 'ignore',
        });
        const publishDeadline = Date.now() + 10_000;
        while (pids.size < 2 && Date.now() < publishDeadline) {
          for (const role of ['engine', 'web'] as const) {
            const pidFile = Bun.file(path.join(root, `${role}.pid`));
            if (!pids.has(role) && (await pidFile.exists())) {
              const text = await pidFile.text();
              if (text !== '') {
                pids.set(role, Number(text));
              }
            }
          }
          await Bun.sleep(10);
        }
        expect([...pids.keys()].sort()).toEqual(['engine', 'web']);
        // Alive under a live supervisor: the parent-death watch does not fire early.
        await Bun.sleep(200);
        expect([...pids.values()].map(isAlive)).toEqual([true, true]);

        supervisor.kill('SIGKILL');
        await supervisor.exited;
        const exitDeadline = Date.now() + 5000;
        while ([...pids.values()].some(isAlive) && Date.now() < exitDeadline) {
          await Bun.sleep(10);
        }
        expect([...pids.values()].map(isAlive)).toEqual([false, false]);
      } finally {
        for (const pid of pids.values()) {
          if (isAlive(pid)) {
            process.kill(pid, 'SIGKILL');
          }
        }
        await rm(root, { force: true, recursive: true });
      }
    },
    20_000,
  );
});

/** A process that gives the built programs, as scripts, to the supervisor of this checkout. */
const startIn = async (
  scripts: Readonly<Record<string, string>>,
  environment: Readonly<Record<string, string>> = {},
): Promise<{
  readonly exitCode: Promise<number>;
  readonly root: string;
  readonly stderr: Promise<string>;
  readonly stop: (signal: NodeJS.Signals) => void;
}> => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'production-start-'));
  for (const [file, text] of Object.entries(scripts)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), text, { mode: 0o755 });
  }
  const main = `import { runProductionMain } from ${JSON.stringify(path.join(import.meta.dir, 'start-production.ts'))};
process.exitCode = await runProductionMain(${JSON.stringify(root)});`;
  const child = Bun.spawn([process.execPath, '--no-env-file', '--eval', main], {
    cwd: root,
    env: { HOME: root, PATH: process.env.PATH ?? '', TMPDIR: root, ...environment },
    stderr: 'pipe',
    stdin: 'ignore',
    stdout: 'ignore',
  });
  return {
    exitCode: child.exited,
    root,
    stderr: new Response(child.stderr).text(),
    stop: (signal) => child.kill(signal),
  };
};

const ENGINE = '.output-build/app/bin/ai-usage-engine';
const WEB = '.output-build/app/bin/ai-usage-web';

/** An engine that publishes where it listens, and is not ready for its first two answers. */
const ENGINE_SCRIPT = `#!${process.execPath}
import { mkdirSync, writeFileSync } from 'node:fs';
const { AI_USAGE_ENGINE_INSTANCE_ID: instanceId, AI_USAGE_ENGINE_STATE_DIR: directory } = process.env;
let asked = 0;
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: ({ headers, url }) => {
    const isKnown = headers.get('authorization') === 'Bearer secret' && headers.get('x-ai-usage-protocol-version') === '5';
    if (!isKnown || new URL(url).pathname !== '/v1/status') {
      return new Response(null, { status: 401 });
    }
    asked += 1;
    if (asked < 3) {
      return Response.json({ instanceId, readiness: 'starting' });
    }
    writeFileSync(process.env.HOME + '/engine.ready', '');
    return Response.json({ instanceId, readiness: 'ready' });
  },
});
mkdirSync(directory, { recursive: true });
writeFileSync(directory + '/rendezvous.json', JSON.stringify({ instanceId, port: server.port, protocolVersion: 5, targetId: 'x', token: 'secret' }));
process.on('SIGTERM', () => {
  writeFileSync(process.env.HOME + '/engine.stopped', process.argv.slice(2).join(' '));
  process.exit(0);
});
`;
const WEB_SCRIPT = `#!${process.execPath}
import { existsSync } from 'node:fs';
const { AI_USAGE_ROOT_DIR, HOME } = process.env;
await Bun.write(HOME + '/web.started', AI_USAGE_ROOT_DIR + (existsSync(HOME + '/engine.ready') ? ' ready' : ' too early'));
process.on('SIGTERM', () => process.exit(0));
setInterval(() => undefined, 1000);
`;

const appears = async (file: string): Promise<boolean> => {
  const deadline = Date.now() + 10_000;
  while (!(await Bun.file(file).exists()) && Date.now() < deadline) {
    await Bun.sleep(10);
  }
  return await Bun.file(file).exists();
};

describe('the built application', () => {
  test('starts as an engine on its port and a web server once that one is ready, and ends as a whole', async () => {
    const { exitCode, root, stderr, stop } = await startIn(
      { [ENGINE]: ENGINE_SCRIPT, [WEB]: WEB_SCRIPT },
      // A proxy of the environment never hears of the engine.
      { AI_USAGE_ENGINE_PORT: '4123', HTTP_PROXY: 'http://127.0.0.1:9', http_proxy: 'http://127.0.0.1:9' },
    );
    try {
      expect(await appears(path.join(root, 'web.started'))).toBe(true);
      expect(await readFile(path.join(root, 'web.started'), 'utf8')).toBe(`${root} ready`);
      stop('SIGTERM');
      expect(await exitCode).toBe(143);
      expect(await readFile(path.join(root, 'engine.stopped'), 'utf8')).toBe('serve --port 4123');
      expect(await stderr).toBe('');
    } finally {
      stop('SIGKILL');
      await rm(root, { force: true, recursive: true });
    }
  }, 20_000);

  test('does not take the engine of somebody else for the one that it started', async () => {
    const stateDirectory = await mkdtemp(path.join(os.tmpdir(), 'production-other-engine-'));
    using other = Bun.serve({
      fetch: () => Response.json({ instanceId: 'another', readiness: 'ready' }),
      hostname: '127.0.0.1',
      port: 0,
    });
    await writeFile(
      path.join(stateDirectory, 'rendezvous.json'),
      JSON.stringify({ instanceId: 'another', port: other.port, protocolVersion: 5, targetId: 'x', token: 'x' }),
    );
    const waiting = waitForEngineReady({
      environment: { AI_USAGE_ENGINE_INSTANCE_ID: 'mine', AI_USAGE_ENGINE_STATE_DIR: stateDirectory },
      signal: AbortSignal.timeout(300),
    });
    await expect(waiting).rejects.toThrow('timed out');
    await rm(stateDirectory, { force: true, recursive: true });
  });

  test('keeps the exit code of the engine that ends first', async () => {
    const { exitCode, root, stderr } = await startIn({ [ENGINE]: '#!/bin/sh\nexit 7\n', [WEB]: WEB_SCRIPT });
    expect(await exitCode).toBe(7);
    expect(await stderr).toBe('Production engine exited first with code 7.\n');
    await rm(root, { force: true, recursive: true });
  });

  test('says what to do when there is no build', async () => {
    const { exitCode, root, stderr } = await startIn({});
    expect(await exitCode).toBe(1);
    expect(await stderr).toBe('There is nothing to start yet. Build the application with: bun run build\n');
    await rm(root, { force: true, recursive: true });
  });

  test('says what to do about settings that the programs do not read, here or in another installation', async () => {
    const programs = { [ENGINE]: ENGINE_SCRIPT, [WEB]: WEB_SCRIPT };
    const exporting = 'bun --no-env-file tools/export-config.ts';
    const here = await startIn({ ...programs, 'ai-usage.config.ts': 'export default {};' });
    expect(await here.exitCode).toBe(1);
    expect(await here.stderr).toBe(
      `${here.root}/ai-usage.config.ts is not read. Write it as ai-usage.config.json with: ${exporting}\n`,
    );
    const elsewhere = await startIn(programs, { AI_USAGE_ROOT_DIR: here.root });
    expect(await elsewhere.exitCode).toBe(1);
    expect(await elsewhere.stderr).toEndWith(` with: AI_USAGE_ROOT_DIR='${here.root}' ${exporting}\n`);

    await writeFile(path.join(here.root, 'ai-usage.config.json'), '{}');
    const written = await startIn(programs, { AI_USAGE_ROOT_DIR: here.root });
    expect(await appears(path.join(written.root, 'web.started'))).toBe(true);
    written.stop('SIGTERM');
    expect(await written.exitCode).toBe(143);
    for (const { root } of [here, elsewhere, written]) {
      await rm(root, { force: true, recursive: true });
    }
  }, 20_000);

  test.each(['x', '65536', '01', '-1'])('refuses the engine port %s', (port) => {
    expect(() => createProductionSupervisorCommands('/srv/ai-usage', { AI_USAGE_ENGINE_PORT: port })).toThrow(
      'AI_USAGE_ENGINE_PORT must be',
    );
  });
});

describe('production environment', () => {
  test('binds both children to one explicit target and leaves the address of the web server to it', () => {
    const rootDirectory = '/srv/ai-usage';
    const homeDirectory = '/var/lib/ai-usage-fixture';
    const hostileAdapterNames = {
      HOST: '0.0.0.0',
      DEVELOPMENT: '1',
      IPV6_ONLY: '1',
      ORIGIN: 'https://attacker.example',
      REUSE_PORT: '1',
      SOCKET_PATH: '/tmp/attacker.sock',
    };
    const environment = createProductionEnvironment(rootDirectory, {
      AI_USAGE_HOME: homeDirectory,
      ...hostileAdapterNames,
      AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES: '1',
      PATH: '/fixture/bin',
      TMPDIR: '/var/tmp/ai-usage-fixture',
    });

    expect(environment).toMatchObject({
      AI_USAGE_DATABASE_PATH: path.join(homeDirectory, '.config/ai-usage/usage-store.sqlite'),
      AI_USAGE_ENGINE_STATE_DIR: path.join(homeDirectory, '.config/ai-usage/engine'),
      AI_USAGE_HOME: homeDirectory,
      AI_USAGE_ROOT_DIR: rootDirectory,
      AI_USAGE_SVELTEKIT_PRIVATE_E2E_OVERRIDES: '0',
      HOME: homeDirectory,
      NODE_ENV: 'production',
      PATH: '/fixture/bin',
      TMPDIR: '/var/tmp/ai-usage-fixture',
      VITE_AI_USAGE_DEMO: '0',
      VITE_AI_USAGE_E2E: '0',
    });
    expect(environment.AI_USAGE_ENGINE_INSTANCE_ID).toMatch(uuidV4Pattern);
    expect(environment.AI_USAGE_TEMP_ROOT).toBe('/var/tmp/ai-usage-fixture');
    expect(environment.AI_USAGE_LOG_DIR).toBe(path.join(rootDirectory, 'logs'));
    // The web server takes its address and its limits from none of these, so they pass through inert, and the supervisor
    // sets none of its configuration itself.
    expect(environment).toMatchObject(hostileAdapterNames);
    expect(Object.keys(environment).filter((key) => key.startsWith('AI_USAGE_WEB_ADAPTER_'))).toEqual([]);
    expect(environment.BODY_SIZE_LIMIT).toBeUndefined();
    expect(environment.CONNECTION_IDLE_TIMEOUT).toBeUndefined();
  });

  test('uses absolute system defaults without accepting relative runtime paths', () => {
    const environment = createProductionEnvironment('/srv/ai-usage', {
      HOME: os.homedir(),
      PATH: '/fixture/bin',
    });
    expect(path.isAbsolute(environment.AI_USAGE_DATABASE_PATH ?? '')).toBe(true);
    expect(() =>
      createProductionEnvironment('/srv/ai-usage', {
        AI_USAGE_DATABASE_PATH: 'relative.sqlite',
        HOME: os.homedir(),
      }),
    ).toThrow('absolute');
  });

  test('passes AI_USAGE_LOG_DIR through unchanged, so the engine and web readers give the one refusal', () => {
    // The supervisor does not judge the log directory: a relative value reaches the engine, which
    // refuses to start with `startupReason=log-dir-invalid`, as it does outside `bun run start`.
    for (const value of ['/var/log/ai-usage-fixture', 'relative-logs']) {
      const environment = createProductionEnvironment('/srv/ai-usage', {
        AI_USAGE_LOG_DIR: value,
        HOME: os.homedir(),
      });
      expect(environment.AI_USAGE_LOG_DIR).toBe(value);
    }
  });
});

describe('root start script', () => {
  /**
   * `bun run` runs a script through `sh -c` when no `bash` is on `PATH` (as under the production
   * smoke's curated PATH), and it forwards a SIGTERM only to that shell. On the Ubuntu CI runner
   * that `sh` stayed the parent of the command it ran, died on the signal, and left the supervisor
   * running until it was killed, with the rendezvous and the writer lock behind. The script
   * replaces the shell with the supervisor, whichever shell runs it.
   */
  test('hands the shell over to the supervisor, so the SIGTERM forwarded by bun run reaches it', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'production-start-script-'));
    const pidFile = path.join(root, 'supervisor.pid');
    const signalFile = path.join(root, 'supervisor.signal');
    let supervisorPid: number | undefined;
    try {
      const rootPackage = JSON.parse(await readFile(path.join(import.meta.dir, '..', 'package.json'), 'utf8')) as {
        scripts?: Record<string, string>;
      };
      const startScript = rootPackage.scripts?.start;
      expect(startScript).toBeString();
      await writeFile(
        path.join(root, 'package.json'),
        JSON.stringify({ name: 'start-script-fixture', private: true, scripts: { start: startScript } }),
      );
      // Stand-in at the path the script runs: it records the signal it receives and exits as the
      // supervisor does on SIGTERM.
      await mkdir(path.join(root, 'tools'));
      await writeFile(
        path.join(root, 'tools', 'start-production.ts'),
        `import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => {
  writeFileSync(${JSON.stringify(signalFile)}, 'SIGTERM');
  process.exit(143);
});
await Bun.write(${JSON.stringify(pidFile)}, String(process.pid));
setInterval(() => undefined, 1000);
`,
      );
      // The only shell on PATH runs the script as a non-final command, so it forks the command and
      // stays its parent, as the CI runner's sh did; only a script that replaces the shell with
      // `exec` hands its process over.
      const hostShell = Bun.which('sh');
      if (hostShell === null) {
        throw new Error('The start script test needs `sh` on the host PATH.');
      }
      const bin = path.join(root, 'bin');
      await mkdir(bin);
      await writeFile(path.join(bin, 'sh'), `#!${hostShell}\nexec ${hostShell} -c "$2\n:"\n`, { mode: 0o755 });
      await symlink(process.execPath, path.join(bin, 'bun'));

      const run = Bun.spawn([process.execPath, '--no-env-file', 'run', 'start'], {
        cwd: root,
        env: { HOME: root, PATH: bin, TMPDIR: root },
        stderr: 'ignore',
        stdin: 'ignore',
        stdout: 'ignore',
      });
      const readyDeadline = Date.now() + 10_000;
      while (supervisorPid === undefined && Date.now() < readyDeadline) {
        const text = (await Bun.file(pidFile).exists()) ? await Bun.file(pidFile).text() : '';
        supervisorPid = text === '' ? undefined : Number(text);
        await Bun.sleep(10);
      }
      expect(supervisorPid).toBeNumber();

      run.kill('SIGTERM');
      await run.exited;
      const signalDeadline = Date.now() + 5000;
      while (!(await Bun.file(signalFile).exists()) && Date.now() < signalDeadline) {
        await Bun.sleep(10);
      }
      expect((await Bun.file(signalFile).exists()) ? await Bun.file(signalFile).text() : 'no signal').toBe('SIGTERM');
      expect(run.exitCode).toBe(143);
    } finally {
      if (supervisorPid !== undefined) {
        try {
          process.kill(supervisorPid, 'SIGKILL');
        } catch {
          // The stand-in already exited on the forwarded SIGTERM.
        }
      }
      await rm(root, { force: true, recursive: true });
    }
  }, 20_000);
});

describe('root scripts of one program', () => {
  /** A checkout with the scripts of this one. Each program that is there says how it was started. */
  const checkoutWith = async (programs: readonly string[]): Promise<string> => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'production program-')));
    const repository = path.resolve(import.meta.dir, '..');
    const { scripts } = JSON.parse(await readFile(path.join(repository, 'package.json'), 'utf8'));
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture', private: true, scripts }));
    await mkdir(path.join(root, 'tools'));
    const starter = 'tools/start-production-program.sh';
    await copyFile(path.join(repository, starter), path.join(root, starter));
    await mkdir(path.join(root, '.output-build/app/bin'), { recursive: true });
    for (const program of programs) {
      const says = `#!/bin/sh\nprintf '%s\\n' '${program}' "$@"\nexit 3\n`;
      await writeFile(path.join(root, '.output-build/app/bin', program), says, { mode: 0o755 });
    }
    return root;
  };
  const run = async (root: string, ...command: readonly string[]) => {
    const child = Bun.spawn([process.execPath, 'run', ...command], { cwd: root, stderr: 'pipe', stdin: 'ignore' });
    const [exitCode, stderr, stdout] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
      new Response(child.stdout).text(),
    ]);
    return { exitCode, stderr, stdout };
  };

  test.each([
    ['cli', ['ai-usage']],
    ['mcp', ['ai-usage-mcp']],
    ['mcp:register:codex', ['ai-usage-mcp', 'register', 'codex']],
    ['mcp:register:opencode', ['ai-usage-mcp', 'register', 'opencode']],
    ['start:web-only', ['ai-usage-web']],
  ])('%s is the built program, whose answer alone is on standard output', async (script, expected) => {
    const root = await checkoutWith(['ai-usage', 'ai-usage-mcp', 'ai-usage-web']);
    const { exitCode, stdout } = await run(root, script, '--since', '2 days');
    expect(stdout).toBe(`${[...expected, '--since', '2 days'].join('\n')}\n`);
    expect(exitCode).toBe(3);
    await rm(root, { force: true, recursive: true });
  });

  test('a program that was not built yet is asked for on standard error', async () => {
    const root = await checkoutWith([]);
    const { exitCode, stderr, stdout } = await run(root, 'cli');
    expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: '' });
    expect(stderr).toContain(
      `There is no ${root}/.output-build/app/bin/ai-usage yet. Build the application with: bun run build`,
    );
    await rm(root, { force: true, recursive: true });
  });
});

describe('root development composition', () => {
  test('passes one explicit runtime target through both strict Turbo tasks', async () => {
    const rootDirectory = path.resolve(import.meta.dir, '..');
    const turboConfig = JSON.parse(await readFile(path.join(rootDirectory, 'turbo.json'), 'utf8')) as {
      tasks?: Record<string, { inputs?: string[]; interruptible?: boolean; passThroughEnv?: string[] }>;
    };
    const rootPackage = JSON.parse(await readFile(path.join(rootDirectory, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };

    expect(rootPackage.scripts?.['dev:typescript']).toContain('AI_USAGE_ROOT_DIR=$PWD');
    for (const taskName of ['@ai-usage/usage-engine#dev', '@ai-usage/web#dev']) {
      const passThroughEnvironment = new Set(turboConfig.tasks?.[taskName]?.passThroughEnv ?? []);
      for (const environmentKey of developmentRuntimeEnvironmentKeys) {
        expect(passThroughEnvironment.has(environmentKey)).toBe(true);
      }
    }
    // The engine's own supervisor owns its watch list (apps/usage-engine/src/dev.ts): a persistent task
    // that is not interruptible is never restarted by `turbo watch`, so inputs here would be a dead copy.
    expect(turboConfig.tasks?.['@ai-usage/usage-engine#dev']?.inputs).toBeUndefined();
    expect(turboConfig.tasks?.['@ai-usage/usage-engine#dev']?.interruptible).toBe(false);
  });
});
