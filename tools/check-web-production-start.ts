import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { buildCandidate } from './build-candidate';
import { type ProductionSupervisorChild, spawnProductionChild, waitForEngineReady } from './start-production';

/**
 * `bun run test:production-start [<directory of a build>]`: a build runs wherever it is copied to, with nothing beside it.
 *
 * It is made anew unless one is named, copied, and started in an empty home with made-up histories, without any other
 * program on the `PATH`. Then it is asked what people ask of it, and has to end without leaving anything behind.
 */

const LOOPBACK_HOST = '127.0.0.1';
const SESSIONS = 64;
const START_DEADLINE_MS = 30_000;
/** The engine gives what runs five seconds to end, and the web server two. */
const END_DEADLINE_MS = 8000;
const REQUEST_DEADLINE_MS = 5000;
const SCRIPT_OF_A_PAGE = /\/_app\/[^"']+\.js/;
const EVERY_SESSION = ['/api/v1/report/activityRange', { harness: [], machine: [], origin: [], range: 'all' }] as const;
/** A day, an hour of it, and how many Sessions were active then. */
const CELL_OF_THE_ACTIVITY = /\[\d+,\d+,(\d+)\]/g;

const check = (claim: string, isSo: boolean, found?: unknown): void => {
  if (!isSo) {
    throw new Error(`Not so: ${claim}.${found === undefined ? '' : ` Found: ${JSON.stringify(found)}`}`);
  }
  console.log(`- ${claim}`);
};

const freePort = async (): Promise<number> => {
  const listener = createServer();
  const port = await new Promise<number>((resolve, reject) => {
    listener.once('error', reject).listen(0, LOOPBACK_HOST, () => {
      const address = listener.address();
      resolve(typeof address === 'object' && address !== null ? address.port : 0);
    });
  });
  await new Promise((resolve) => listener.close(resolve));
  return port;
};

const isFree = async (port: number): Promise<boolean> => {
  const listener = createServer();
  const isSo = await new Promise<boolean>((resolve) => {
    listener.once('error', () => resolve(false)).listen(port, LOOPBACK_HOST, () => resolve(true));
  });
  await new Promise((resolve) => listener.close(resolve));
  return isSo;
};

interface Answer {
  readonly status: number | undefined;
  readonly text: string;
  readonly type: string | undefined;
}

/** A page of `origin` asks, as its browser would. Without a body it only reads a file. */
const ask = async (port: number, where: string, body?: unknown, origin = `http://${LOOPBACK_HOST}:${port}`) =>
  await new Promise<Answer>((resolve, reject) => {
    const isOwn = origin.endsWith(`${LOOPBACK_HOST}:${port}`);
    const headers = {
      'content-type': 'application/json',
      origin,
      'sec-fetch-site': isOwn ? 'same-origin' : 'cross-site',
    };
    request(
      {
        host: LOOPBACK_HOST,
        method: body === undefined ? 'GET' : 'POST',
        path: where,
        port,
        signal: AbortSignal.timeout(REQUEST_DEADLINE_MS),
        ...(body === undefined ? {} : { headers }),
      },
      (response) => {
        const { headers: answered, statusCode: status } = response;
        text(response).then((all) => resolve({ status, text: all, type: answered['content-type'] }), reject);
      },
    )
      .on('error', reject)
      .end(body === undefined ? undefined : JSON.stringify(body));
  });

/** What `find` answers once it is something, unless `running` ends before. */
const eventually = async <Found>(
  what: string,
  running: ProductionSupervisorChild,
  find: () => Promise<Found | undefined>,
): Promise<Found> => {
  const deadline = Date.now() + START_DEADLINE_MS;
  while (Date.now() < deadline && running.exitCode === null) {
    const found = await find().catch(() => undefined);
    if (found !== undefined) {
      return found;
    }
    await Bun.sleep(50);
  }
  throw new Error(`Not so after ${START_DEADLINE_MS / 1000} s, or the program ended: ${what}.`);
};

const writeHistories = async (home: string): Promise<void> => {
  const directory = path.join(home, '.codex', 'sessions', '2026', '01', '01');
  await mkdir(directory, { recursive: true });
  for (let index = 0; index < SESSIONS; index += 1) {
    const id = `production-start-${index}`;
    const used = { cached_input_tokens: index, input_tokens: index + 10, output_tokens: index + 20 };
    const records = [
      {
        payload: { cwd: `/work/project-${index % 8}`, id },
        timestamp: '2026-01-01T00:00:00.000Z',
        type: 'session_meta',
      },
      {
        payload: {
          info: { total_token_usage: { ...used, total_tokens: index * 2 + 30 } },
          type: 'token_count',
        },
        timestamp: '2026-01-01T00:01:00.000Z',
        type: 'event_msg',
      },
    ];
    await writeFile(
      path.join(directory, `${id}.jsonl`),
      records.map((record) => `${JSON.stringify(record)}\n`).join(''),
    );
  }
};

const checkApplication = async (application: string, directory: string): Promise<void> => {
  const home = path.join(directory, 'home');
  const state = path.join(home, '.config', 'ai-usage', 'engine');
  const database = path.join(home, '.config', 'ai-usage', 'usage-store.sqlite');
  const [port, enginePort] = [await freePort(), await freePort()];
  await writeHistories(home);
  await mkdir(path.join(directory, 'tmp'), { mode: 0o700 });
  const environment = {
    AI_USAGE_ENGINE_INSTANCE_ID: crypto.randomUUID(),
    AI_USAGE_ENGINE_STATE_DIR: state,
    HOME: home,
    LOG_LEVEL: 'error',
    PATH: path.join(directory, 'no-programs'),
    PORT: String(port),
    TMPDIR: path.join(directory, 'tmp'),
  };
  const options = { cwd: application, env: environment };
  const programOf = (name: string): string => path.join(application, 'bin', name);
  const started: ProductionSupervisorChild[] = [];
  const start = (role: 'engine' | 'web', ...command: readonly string[]): ProductionSupervisorChild => {
    const child = spawnProductionChild(role, command, options);
    started.push(child);
    return child;
  };
  const run = async (name: string, ...args: readonly string[]) => {
    const child = Bun.spawn([programOf(name), ...args], {
      ...options,
      stderr: 'pipe',
      stdin: 'ignore',
      stdout: 'pipe',
    });
    const [exitCode, stderr, stdout] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
      new Response(child.stdout).text(),
    ]);
    return { exitCode, stderr, stdout };
  };

  try {
    const engine = start('engine', programOf('ai-usage-engine'), 'serve', '--port', String(enginePort));
    const isReady = waitForEngineReady({ environment, signal: AbortSignal.timeout(START_DEADLINE_MS) });
    const ended = await Promise.race([isReady, engine.exited]);
    check('the engine starts', ended === undefined, ended);
    const web = start('web', programOf('ai-usage-web'));
    await eventually('the web server answers', web, async () => await ask(port, '/'));
    check('the web server answers', true);

    for (const page of ['/', '/work', '/skills', '/sources']) {
      const { status, text: document, type } = await ask(port, page);
      const [script] = document.match(SCRIPT_OF_A_PAGE) ?? [];
      const code = script === undefined ? undefined : await ask(port, script);
      const isServed = status === 200 && type?.startsWith('text/html') && code?.status === 200;
      check(`the page ${page} is there with its scripts`, isServed === true, { code: code?.status, status, type });
    }

    // Collecting them takes a moment.
    await eventually('a read counts every Session', web, async () => {
      const { text: answer } = await ask(port, ...EVERY_SESSION);
      const counted = [...answer.matchAll(CELL_OF_THE_ACTIVITY)].reduce(
        (sum, [, sessions]) => sum + Number(sessions),
        0,
      );
      return counted === SESSIONS ? counted : undefined;
    });
    check(`a read counts the ${SESSIONS} Sessions of the histories`, true);

    const command = ['/api/source-control/command', { command: 'detect-all' }] as const;
    const mutation = await ask(port, ...command);
    check('a mutation reaches the engine', mutation.status === 200 && mutation.text.includes('"ok":true'), mutation);
    const foreign = await ask(port, ...command, 'https://elsewhere.example');
    check('one of a foreign origin is refused', foreign.status === 403, foreign);
    const peeking = await ask(port, ...EVERY_SESSION, 'https://elsewhere.example');
    check('and so is its read', peeking.status === 403, peeking);

    const second = await run('ai-usage-engine', 'serve');
    const isRefused = second.exitCode !== 0 && second.stderr.includes('writer-lock-contended');
    check('a second engine is refused', isRefused && engine.exitCode === null, second);
    const report = await run('ai-usage', '--json');
    check('the command line finds the engine', report.exitCode === 0 && report.stdout.includes('production-start-'), {
      ...report,
      stdout: report.stdout.slice(0, 200),
    });

    for (const child of [web, engine]) {
      child.signal('SIGTERM');
    }
    const ends = Promise.all([web.exited, engine.exited]);
    const codes = await Promise.race([ends, Bun.sleep(END_DEADLINE_MS).then(() => 'none in time')]);
    check('both end on SIGTERM without a failure', Bun.deepEquals(codes, [0, 0]), codes);
    check('nothing that they started is left', !started.some((child) => child.isAlive()));
    const files = [path.join(state, 'rendezvous.json'), `${database}.engine.lock`];
    const left = await Promise.all(files.map(async (file) => await Bun.file(file).exists()));
    check('the files that name a running engine are gone', !left.includes(true), left);
    check('their ports are free', (await isFree(port)) && (await isFree(enginePort)));
  } finally {
    for (const child of started.filter((one) => one.isAlive())) {
      child.signal('SIGKILL');
    }
  }
};

if (import.meta.main) {
  const [given] = process.argv.slice(2);
  const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-production-start-'));
  try {
    const build = given === undefined ? path.join(directory, 'build') : path.resolve(given);
    if (given === undefined) {
      await buildCandidate(path.resolve(import.meta.dirname, '..'), { isVerification: false, out: build });
    }
    const application = path.join(directory, 'another place');
    await cp(build, application, { recursive: true });
    if (given === undefined) {
      await rm(build, { recursive: true });
    }
    await checkApplication(application, directory);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
  process.exit(0);
}
