import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type DevelopmentRole, developmentRoles } from './dev';

const temporaryDirectories: string[] = [];
const running: Bun.Subprocess[] = [];

afterEach(async () => {
  // Each ends what it started.
  for (const child of running.splice(0)) {
    child.kill('SIGKILL');
    await child.exited;
  }
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

/** What a stand-in says of each start: itself, its process, its arguments and what it was told. */
interface Started {
  readonly api?: string;
  readonly arguments: readonly string[];
  readonly installation?: string;
  readonly name: string;
  readonly pid: number;
  readonly port?: string;
  readonly program: string;
}

/** A program that says so when it starts, and runs until it is told to end. */
const program = (log: string, behaviour = '') => `#!${process.execPath}
import { appendFileSync } from 'node:fs';
import path from 'node:path';
const { AI_USAGE_DEVELOPMENT_API: api, AI_USAGE_ROOT_DIR: installation, PORT: port } = process.env;
const started = { api, arguments: process.argv.slice(2), installation, name: path.basename(process.argv[1]), pid: process.pid, port, program: process.argv[1] };
appendFileSync(${JSON.stringify(log)}, JSON.stringify(started) + '\\n');
process.on('SIGTERM', () => process.exit(0));
setInterval(() => undefined, 1000);
${behaviour}
`;

/** Like cargo, it makes a file anew only when its source changed, and none when one of the sources is wrong. */
const CARGO = `#!${process.execPath}
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
const names = process.argv.flatMap((option, index) => (process.argv[index - 1] === '--package' ? [option] : []));
const sources = names.map((name) => [name, readFileSync('crates/' + name + '/main.rs', 'utf8')]);
if (sources.some(([, source]) => source === 'wrong')) {
  console.error('error: could not compile');
  process.exit(101);
}
mkdirSync('target/debug', { recursive: true });
for (const [name, source] of sources) {
  const executable = process.cwd() + '/target/debug/' + name;
  if (!existsSync(executable) || readFileSync(executable, 'utf8') !== source) {
    writeFileSync(executable + '.new', source, { mode: 0o755 });
    renameSync(executable + '.new', executable);
  }
  console.log(JSON.stringify({ executable, reason: 'compiler-artifact', target: { name } }));
}
`;

const ENGINE = 'ai-usage-engine';
const WEB = 'ai-usage-web';

const develop = async (
  roles: readonly DevelopmentRole[],
  {
    behaviour = {},
    files = {},
  }: { readonly behaviour?: Record<string, string>; readonly files?: Record<string, string> } = {},
) => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-dev-'));
  temporaryDirectories.push(root);
  const tools = path.join(root, 'bin');
  const log = path.join(root, 'started');
  const sourceOf = (name: string): string => path.join(root, 'crates', name, 'main.rs');
  await mkdir(tools);
  await mkdir(path.join(root, 'apps/web'), { recursive: true });
  for (const name of [ENGINE, WEB]) {
    await mkdir(path.dirname(sourceOf(name)), { recursive: true });
    await writeFile(sourceOf(name), program(log, behaviour[name]));
  }
  await writeFile(path.join(tools, 'cargo'), CARGO, { mode: 0o755 });
  // Bun makes what the pages need, and then is Vite.
  const bun = `#!/bin/sh\ncase "$*" in *' vite '*) exec '${path.join(tools, 'vite')}' "$@" ;; esac\necho "$*" >> '${root}/prepared'\n`;
  await writeFile(path.join(tools, 'bun'), bun, { mode: 0o755 });
  await writeFile(path.join(tools, 'vite'), program(log, behaviour.vite), { mode: 0o755 });
  for (const [name, text] of Object.entries(files)) {
    await writeFile(path.join(root, name), text);
  }
  const main = `import { runDevelopment } from ${JSON.stringify(path.join(import.meta.dir, 'dev.ts'))};
process.exit(await runDevelopment(${JSON.stringify(root)}, ${JSON.stringify(roles)}));`;
  const child = Bun.spawn([process.execPath, '--no-orphans', '--no-env-file', '--eval', main], {
    cwd: root,
    env: { HOME: root, PATH: `${tools}:${process.env.PATH ?? ''}`, PORT: '4321', TMPDIR: root },
    stderr: Bun.file(path.join(root, 'told')),
    stdin: 'ignore',
    stdout: 'ignore',
  });
  running.push(child);

  const until = async (what: string, isSo: () => Promise<boolean>): Promise<void> => {
    const deadline = Date.now() + 10_000;
    while (!(await isSo())) {
      if (Date.now() > deadline) {
        throw new Error(`${what}\n${await readFile(path.join(root, 'told'), 'utf8')}`);
      }
      await Bun.sleep(10);
    }
  };
  const started = async (): Promise<readonly Started[]> =>
    existsSync(log)
      ? (await readFile(log, 'utf8'))
          .split('\n')
          .flatMap((line): readonly Started[] => (line === '' ? [] : [JSON.parse(line)]))
      : [];
  return {
    change: async (name: string, text?: string): Promise<void> =>
      await writeFile(sourceOf(name), text ?? `${program(log)}// changed`),
    child,
    prepared: async (): Promise<readonly string[]> =>
      existsSync(path.join(root, 'prepared'))
        ? (await readFile(path.join(root, 'prepared'), 'utf8')).trim().split('\n')
        : [],
    root,
    startedAfter: async (count: number): Promise<readonly Started[]> => {
      await until(`Not ${count} starts`, async () => (await started()).length >= count);
      return await started();
    },
    told: async (words: string): Promise<void> =>
      await until(`Not told: ${words}`, async () => (await readFile(path.join(root, 'told'), 'utf8')).includes(words)),
  };
};

const isAlive = ({ pid }: Started): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** In no order, since each says by itself when it starts. */
const namesOf = (started: readonly Started[]): readonly string[] => started.map(({ name }) => name).sort();

const the = (name: string, started: readonly Started[]): Started => {
  const last = started.findLast((one) => one.name === name);
  if (last === undefined) {
    throw new Error(`${name} did not start.`);
  }
  return last;
};

describe('the application from its sources', () => {
  test('is the engine, the web server and the pages, which ask that web server', async () => {
    const { child, prepared, root, startedAfter } = await develop(['engine', 'web']);
    const started = await startedAfter(3);
    expect(namesOf(started)).toEqual([ENGINE, WEB, 'vite']);
    const [engine, web, vite] = [ENGINE, WEB, 'vite'].map((name) => the(name, started));
    expect(engine).toMatchObject({ arguments: ['serve'], installation: root });
    // Cargo replaces its own file while the engine may need it.
    expect(engine?.program).toBe(path.join(root, '.output-build/dev/bin', ENGINE));
    expect(web).toMatchObject({ arguments: [], installation: root });
    expect(vite?.api).toBe(`http://127.0.0.1:${web?.port}`);
    expect(vite?.arguments.join(' ')).toEndWith(
      '--config vite.static.config.ts --host 127.0.0.1 --port 4321 --strictPort',
    );
    expect(await prepared()).toEqual([
      '--no-env-file --filter @ai-usage/design-system build',
      '--no-env-file --filter @ai-usage/api-client build',
      '--no-env-file run --cwd apps/web dev:prepare',
    ]);

    child.kill('SIGTERM');
    expect(await child.exited).toBe(143);
    expect(started.filter(isAlive)).toEqual([]);
    expect(await readFile(path.join(root, 'told'), 'utf8')).toBe(
      `The pages are at http://127.0.0.1:4321/. The web server at port ${web?.port} only answers them.\n`,
    );
  }, 20_000);

  test('starts only the program again whose file changed, where the pages ask for it', async () => {
    const { change, startedAfter } = await develop(['engine', 'web']);
    const before = await startedAfter(3);
    await change(WEB);
    const after = await startedAfter(4);
    expect(namesOf(after.slice(3))).toEqual([WEB]);
    expect(the(WEB, after).port).toBe(the(WEB, before).port);
    expect(isAlive(the(WEB, before))).toBe(false);
    expect([ENGINE, 'vite'].map((name) => isAlive(the(name, before)))).toEqual([true, true]);

    await change(ENGINE);
    const last = await startedAfter(5);
    expect(namesOf(last.slice(4))).toEqual([ENGINE]);
    expect(isAlive(the(WEB, after))).toBe(true);
  }, 20_000);

  test('goes on with what runs when a build fails, and with the next change that builds', async () => {
    const { change, startedAfter, told } = await develop(['engine', 'web']);
    const before = await startedAfter(3);
    await change(ENGINE, 'wrong');
    await told('cargo build exited 101. What runs goes on. The next change builds again.');
    expect(before.map(isAlive)).toEqual([true, true, true]);
    await change(ENGINE);
    expect(namesOf((await startedAfter(4)).slice(3))).toEqual([ENGINE]);
  }, 20_000);

  test('says that a program ended by itself, and starts it with the next change', async () => {
    const { change, startedAfter, told } = await develop(['engine', 'web'], {
      behaviour: { [ENGINE]: 'process.exit(7);' },
    });
    await told(`${ENGINE} ended with code 7. It starts again with the next change.`);
    const before = await startedAfter(3);
    expect(isAlive(the(WEB, before))).toBe(true);
    // The file of the engine stays the same.
    await change(WEB);
    expect(namesOf((await startedAfter(5)).slice(3))).toEqual([ENGINE, WEB]);
  }, 20_000);

  test('ends with Vite', async () => {
    const { child, startedAfter, told } = await develop(['engine', 'web'], {
      behaviour: { vite: 'setTimeout(() => process.exit(5), 100);' },
    });
    expect(await child.exited).toBe(5);
    await told('Vite ended with code 5.');
    expect((await startedAfter(3)).filter(isAlive)).toEqual([]);
  }, 20_000);

  test('leaves nothing behind when it is killed', async () => {
    const { child, startedAfter } = await develop(['engine', 'web']);
    const started = await startedAfter(3);
    child.kill('SIGKILL');
    await child.exited;
    const deadline = Date.now() + 5000;
    while (started.some(isAlive) && Date.now() < deadline) {
      await Bun.sleep(10);
    }
    expect(started.filter(isAlive)).toEqual([]);
  }, 20_000);

  test('is the engine alone, or the web server and the pages, when that is asked for', async () => {
    const engine = await develop(['engine']);
    await engine.startedAfter(1);
    const web = await develop(['web']);
    expect(namesOf(await web.startedAfter(2))).toEqual([WEB, 'vite']);
    expect(namesOf(await engine.startedAfter(1))).toEqual([ENGINE]);
    expect(await engine.prepared()).toEqual([]);
  }, 20_000);

  test('builds nothing for settings that the programs do not read', async () => {
    const { child, root, told } = await develop(['engine', 'web'], {
      files: { 'ai-usage.config.ts': 'export default {};' },
    });
    expect(await child.exited).toBe(1);
    await told(
      'ai-usage.config.ts is not read. Write it as ai-usage.config.json with: bun --no-env-file tools/export-config.ts',
    );
    expect(await readdir(root)).not.toContain('target');
  });

  test('knows what it is asked for', () => {
    expect(developmentRoles([])).toEqual(['engine', 'web']);
    expect(developmentRoles(['--engine'])).toEqual(['engine']);
    expect(developmentRoles(['--web'])).toEqual(['web']);
    for (const args of [['--both'], ['--engine', '--web']]) {
      expect(() => developmentRoles(args)).toThrow('Usage:');
    }
  });
});
